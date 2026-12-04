use image::{Rgba, Rgba32FImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RawBalance {
    #[default]
    AsShot,
    Auto,
    Daylight,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct RawDevelop {
    pub exposure: f32,
    pub balance: RawBalance,
}

impl RawDevelop {
    pub(crate) fn validate(self) -> Result<()> {
        if !(-8. ..=8.).contains(&self.exposure) {
            return Err(Error::Invalid(
                "RAW exposure must be between -8 and 8 stops",
            ));
        }
        Ok(())
    }
}

pub(crate) fn expose_raw(image: &mut Rgba32FImage, exposure: f32) {
    if exposure != 0. {
        let gain = exposure.exp2();
        for pixel in image.pixels_mut() {
            for channel in &mut pixel.0[..3] {
                *channel *= gain;
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GradeMode {
    #[default]
    Tonal,
    Chromatic,
    Statistical,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HistogramMode {
    #[default]
    Keep,
    Equalize,
    Match,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Range {
    #[default]
    Master,
    Shadows,
    Midtones,
    Highlights,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Alpha {
    #[default]
    Preserve,
    Grade,
    Unpremultiply,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct ProcessingControls {
    pub channels: [bool; 3],
    pub range: Range,
    pub clip_black: bool,
    pub clip_white: bool,
    pub reverse: bool,
    pub alpha: Alpha,
}

impl Default for ProcessingControls {
    fn default() -> Self {
        Self {
            channels: [true; 3],
            range: Range::Master,
            clip_black: false,
            clip_white: false,
            reverse: false,
            alpha: Alpha::Preserve,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Grade {
    pub gain: f32,
    pub lift: f32,
    pub gamma: f32,
    pub contrast: f32,
    pub brightness: f32,
    pub input_low: f32,
    pub input_high: f32,
    pub output_low: f32,
    pub output_high: f32,
    pub hue: f32,
    pub saturation: f32,
    pub tint: f32,
    pub suppression: [f32; 6],
    pub histogram: HistogramMode,
}

impl Default for Grade {
    fn default() -> Self {
        Self {
            gain: 1.,
            lift: 0.,
            gamma: 1.,
            contrast: 1.,
            brightness: 0.,
            input_low: 0.,
            input_high: 1.,
            output_low: 0.,
            output_high: 1.,
            hue: 0.,
            saturation: 1.,
            tint: 0.,
            suppression: [1.; 6],
            histogram: HistogramMode::Keep,
        }
    }
}

impl Grade {
    pub(crate) fn validate(self) -> Result<()> {
        if !(0.001..=8.).contains(&self.gain)
            || !(-2. ..=2.).contains(&self.lift)
            || !(0.05..=8.).contains(&self.gamma)
            || !(0.001..=8.).contains(&self.contrast)
            || !(-2. ..=2.).contains(&self.brightness)
            || !(-4. ..=4.).contains(&self.input_low)
            || !(-4. ..=4.).contains(&self.input_high)
            || !(0.001..=8.).contains(&(self.input_high - self.input_low))
            || !(-4. ..=4.).contains(&self.output_low)
            || !(-4. ..=4.).contains(&self.output_high)
            || !(0.001..=8.).contains(&(self.output_high - self.output_low))
            || !(-180. ..=180.).contains(&self.hue)
            || !(0. ..=5.).contains(&self.saturation)
            || !(-1. ..=1.).contains(&self.tint)
            || self
                .suppression
                .iter()
                .any(|value| !(0. ..=1.).contains(value))
        {
            return Err(Error::Invalid("Color settings exceed the supported range"));
        }
        Ok(())
    }

    fn tonal(self, x: f32, reverse: bool) -> f32 {
        let power = |value: f32, gamma: f32| value.signum() * value.abs().powf(gamma);
        let pivot = 0.18;
        if reverse {
            let x = self.input_low
                + (x - self.output_low) * (self.input_high - self.input_low)
                    / (self.output_high - self.output_low);
            let x = (x - self.brightness - pivot) / self.contrast + pivot;
            (power(x, self.gamma) - self.lift) / self.gain
        } else {
            let x = power(x * self.gain + self.lift, self.gamma.recip());
            let x = (x - pivot) * self.contrast + pivot + self.brightness;
            self.output_low
                + (x - self.input_low) * (self.output_high - self.output_low)
                    / (self.input_high - self.input_low)
        }
    }

    fn chromatic(self, rgb: [f32; 3], reverse: bool) -> [f32; 3] {
        let original = rgb;
        let sign = if reverse { -1. } else { 1. };
        let luminance = luma(rgb);
        let u = rgb[2] - luminance;
        let v = rgb[0] - luminance;
        let (sin, cos) = (self.hue * sign).to_radians().sin_cos();
        let b = u * cos - v * sin;
        let r = u * sin + v * cos;
        let centered = [r, -(0.2126 * r + 0.0722 * b) / 0.7152, b];
        let hue = hue_index(original);
        let lo = hue.floor() as usize;
        let mix = hue.fract();
        let suppression =
            self.suppression[lo % 6] * (1. - mix) + self.suppression[(lo + 1) % 6] * mix;
        let saturation = if reverse {
            self.saturation.max(0.001).recip()
        } else {
            self.saturation * suppression
        };
        let tint = self.tint * sign * 0.1;
        [
            luminance + centered[0] * saturation + tint,
            luminance + centered[1] * saturation - tint * 0.398,
            luminance + centered[2] * saturation + tint,
        ]
    }

    pub(crate) fn apply(
        self,
        mode: GradeMode,
        controls: ProcessingControls,
        mut image: Rgba32FImage,
        reference: Option<&Rgba32FImage>,
    ) -> Rgba32FImage {
        let curves = match (mode, self.histogram) {
            (GradeMode::Statistical, HistogramMode::Equalize) => {
                Some(histogram_curves(&image, None, controls.reverse))
            }
            (GradeMode::Statistical, HistogramMode::Match) => {
                reference.map(|target| histogram_curves(&image, Some(target), controls.reverse))
            }
            _ => None,
        };
        for pixel in image.pixels_mut() {
            let [r, g, b, alpha] = pixel.0;
            let rgb = if controls.alpha == Alpha::Unpremultiply && alpha > 0. {
                [r / alpha, g / alpha, b / alpha]
            } else {
                [r, g, b]
            };
            let luminance = luma(rgb).clamp(0., 1.);
            let weight = match controls.range {
                Range::Master => 1.,
                Range::Shadows => (1. - 2. * luminance).clamp(0., 1.),
                Range::Midtones => (1. - (2. * luminance - 1.).abs()).clamp(0., 1.),
                Range::Highlights => (2. * luminance - 1.).clamp(0., 1.),
            };
            let applied = match mode {
                GradeMode::Tonal => rgb.map(|value| self.tonal(value, controls.reverse)),
                GradeMode::Chromatic => self.chromatic(rgb, controls.reverse),
                GradeMode::Statistical => std::array::from_fn(|i| {
                    let value = rgb[i];
                    if let Some(curves) = &curves
                        && (0. ..=1.).contains(&value)
                    {
                        curves[i][bin(value)]
                    } else {
                        value
                    }
                }),
            };
            let finish = |value: f32| {
                let value = if controls.clip_black {
                    value.max(0.)
                } else {
                    value
                };
                if controls.clip_white {
                    value.min(1.)
                } else {
                    value
                }
            };
            let rgb: [f32; 3] = std::array::from_fn(|i| {
                let value = if controls.channels[i] {
                    finish(rgb[i] + (applied[i] - rgb[i]) * weight)
                } else {
                    rgb[i]
                };
                if controls.alpha == Alpha::Unpremultiply && alpha > 0. {
                    value * alpha
                } else {
                    value
                }
            });
            let alpha = if controls.alpha == Alpha::Grade && mode == GradeMode::Tonal {
                finish(alpha + (self.tonal(alpha, controls.reverse) - alpha) * weight)
            } else {
                alpha
            };
            *pixel = Rgba([rgb[0], rgb[1], rgb[2], alpha]);
        }
        image
    }
}

fn luma([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn hue_index([r, g, b]: [f32; 3]) -> f32 {
    let hi = r.max(g).max(b);
    let delta = hi - r.min(g).min(b);
    if delta <= f32::EPSILON {
        return 0.;
    }
    let hue = if hi == r {
        (g - b) / delta
    } else if hi == g {
        2. + (b - r) / delta
    } else {
        4. + (r - g) / delta
    };
    hue.rem_euclid(6.)
}

const BINS: usize = 1024;
fn bin(value: f32) -> usize {
    (value.clamp(0., 1.) * (BINS - 1) as f32).round() as usize
}
fn distribution(image: &Rgba32FImage) -> [[f32; BINS]; 3] {
    let mut values = [[0.; BINS]; 3];
    for pixel in image.pixels() {
        let weight = pixel[3].clamp(0., 1.);
        for channel in 0..3 {
            if (0. ..=1.).contains(&pixel[channel]) {
                values[channel][bin(pixel[channel])] += weight;
            }
        }
    }
    values.map(|mut histogram| {
        let total: f32 = histogram.iter().sum();
        let mut sum = 0.;
        for value in &mut histogram {
            sum += *value;
            *value = sum / total.max(1.);
        }
        histogram
    })
}

fn histogram_curves(
    source: &Rgba32FImage,
    reference: Option<&Rgba32FImage>,
    reverse: bool,
) -> [[f32; BINS]; 3] {
    let source = distribution(source);
    let target = reference
        .map(distribution)
        .unwrap_or_else(|| [std::array::from_fn(|i| i as f32 / (BINS - 1) as f32); 3]);
    let (source, target) = if reverse {
        (target, source)
    } else {
        (source, target)
    };
    std::array::from_fn(|channel| {
        if source[channel][BINS - 1] < 0.5 || target[channel][BINS - 1] < 0.5 {
            return std::array::from_fn(|i| i as f32 / (BINS - 1) as f32);
        }
        std::array::from_fn(|i| {
            target[channel]
                .partition_point(|percent| *percent < source[channel][i])
                .min(BINS - 1) as f32
                / (BINS - 1) as f32
        })
    })
}
