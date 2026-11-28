use image::{Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

type Rgb = [f64; 3];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    Normal,
    Screen,
    Dissolve,
    Darken,
    Multiply,
    ColorBurn,
    LinearBurn,
    DarkerColor,
    Lighten,
    ColorDodge,
    LinearDodge,
    LighterColor,
    Overlay,
    SoftLight,
    HardLight,
    VividLight,
    LinearLight,
    PinLight,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
    Hypotenuse,
    Geometric,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Operator {
    Over,
    In,
    HeldOut,
    Atop,
    Xor,
    Conjoint,
    Disjoint,
    Mask,
    Stencil,
    Under,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Merge {
    pub mode: BlendMode,
    pub operator: Operator,
    pub additive: f64,
    pub alpha_gain: f64,
    pub burn_in: f64,
    pub blend: f64,
}

impl Merge {
    pub(crate) fn validate(self) -> Result<()> {
        if [self.additive, self.burn_in, self.blend]
            .into_iter()
            .any(|v| !(0.0..=1.0).contains(&v))
            || !(0.0..=4.0).contains(&self.alpha_gain)
        {
            return Err(Error::Invalid(
                "Merge controls are outside their supported range",
            ));
        }
        Ok(())
    }

    pub(crate) fn render(
        self,
        background: &RgbaImage,
        foreground: &RgbaImage,
        mask: Option<&RgbaImage>,
    ) -> RgbaImage {
        let mask_alpha = mask.is_some_and(|mask| mask.pixels().any(|pixel| pixel[3] != 255));
        RgbaImage::from_fn(background.width(), background.height(), |x, y| {
            let background = background.get_pixel(x, y);
            let coverage = match mask {
                None => 1.0,
                Some(mask) => mask.get_pixel_checked(x, y).map_or(0.0, |p| {
                    if mask_alpha {
                        f64::from(p[3]) / 255.0
                    } else {
                        luminance(rgb(*p))
                    }
                }),
            };
            let amount = self.blend * coverage;
            if amount == 0.0 {
                return *background;
            }
            let foreground = foreground
                .get_pixel_checked(x, y)
                .copied()
                .unwrap_or(Rgba([0; 4]));
            let normalized = |pixel: Rgba<u8>| pixel.0.map(|value| f64::from(value) / 255.);
            Rgba(
                self.pixel(
                    normalized(*background),
                    normalized(foreground),
                    amount,
                    x,
                    y,
                )
                .map(byte),
            )
        })
    }

    pub(crate) fn render_float(
        self,
        background: &Rgba32FImage,
        foreground: &Rgba32FImage,
        mask: Option<&Rgba32FImage>,
    ) -> Rgba32FImage {
        let mask_alpha = mask.is_some_and(|mask| mask.pixels().any(|pixel| pixel[3] != 1.));
        Rgba32FImage::from_fn(background.width(), background.height(), |x, y| {
            let bg = background.get_pixel(x, y);
            let coverage = mask.map_or(1., |mask| {
                mask.get_pixel_checked(x, y).map_or(0., |pixel| {
                    let [r, g, b, a] = pixel.0.map(f64::from);
                    if mask_alpha {
                        a.clamp(0., 1.)
                    } else {
                        luminance([r, g, b]).clamp(0., 1.)
                    }
                })
            });
            if coverage == 0. {
                return *bg;
            }
            let fg = foreground
                .get_pixel_checked(x, y)
                .map_or([0.; 4], |pixel| pixel.0.map(f64::from));
            Rgba(
                self.pixel(bg.0.map(f64::from), fg, self.blend * coverage, x, y)
                    .map(|sample| sample as f32),
            )
        })
    }

    fn pixel(self, bg: [f64; 4], fg: [f64; 4], amount: f64, x: u32, y: u32) -> [f64; 4] {
        let [br, bg, bb, ba] = bg;
        let [fr, fg, fb, fa] = fg;
        let (b, f) = ([br, bg, bb], [fr, fg, fb]);
        let ba = ba.clamp(0., 1.);
        let source_alpha = fa.clamp(0., 1.);
        let mut fa = (source_alpha * self.alpha_gain).clamp(0.0, 1.0);
        if self.mode == BlendMode::Dissolve {
            let hash = x.wrapping_mul(0x9e37_79b9) ^ y.wrapping_mul(0x85eb_ca6b);
            let hash = (hash ^ (hash >> 16)).wrapping_mul(0x7feb_352d);
            let hash = (hash ^ (hash >> 15)).wrapping_mul(0x846c_a68b);
            fa = if f64::from(hash ^ (hash >> 16)) / (f64::from(u32::MAX) + 1.0) < fa {
                1.0
            } else {
                0.0
            };
        }
        let effective = fa * (1.0 - self.burn_in);
        let (sf, sb) = self.operator.factors(effective, ba);
        let result_alpha = (sf * effective + sb * ba).clamp(0.0, 1.0);
        let alpha = (ba + (result_alpha - ba) * amount).clamp(0.0, 1.0);
        if alpha <= 0.0 {
            return [0.; 4];
        }
        let mixed = self.mode.mix(b, f);
        let fg_gain = if self.mode == BlendMode::Normal && source_alpha > 0. {
            fa * (1.0 - self.additive) + self.alpha_gain * self.additive
        } else {
            fa
        };
        let mut out = [0.; 4];
        for i in 0..3 {
            let foreground = f[i] + (mixed[i] - f[i]) * ba;
            let base = ba * b[i];
            let result = sf * fg_gain * foreground + sb * base;
            out[i] = (base + (result - base) * amount) / alpha;
        }
        out[3] = alpha;
        out
    }
}

impl Operator {
    fn factors(self, f: f64, b: f64) -> (f64, f64) {
        match self {
            Self::Over => (1.0, 1.0 - f),
            Self::In => (b, 0.0),
            Self::HeldOut => (1.0 - b, 0.0),
            Self::Atop => (b, 1.0 - f),
            Self::Xor => (1.0 - b, 1.0 - f),
            Self::Conjoint => (1.0, if b == 0.0 { 0.0 } else { (b - f.min(b)) / b }),
            Self::Disjoint => (
                1.0,
                if b == 0.0 {
                    0.0
                } else {
                    (b - (f + b - 1.0).max(0.0)) / b
                },
            ),
            Self::Mask => (0.0, f),
            Self::Stencil => (0.0, 1.0 - f),
            Self::Under => (1.0 - b, 1.0),
        }
    }
}

fn rgb(pixel: Rgba<u8>) -> Rgb {
    [pixel[0], pixel[1], pixel[2]].map(|value| f64::from(value) / 255.0)
}
fn byte(value: f64) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}
fn luminance([r, g, b]: Rgb) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}
fn saturation(color: Rgb) -> f64 {
    color.into_iter().fold(0.0, f64::max) - color.into_iter().fold(1.0, f64::min)
}
fn with_luminance(mut color: Rgb, light: f64) -> Rgb {
    let delta = light - luminance(color);
    color = color.map(|v| v + delta);
    let low = color.into_iter().fold(f64::INFINITY, f64::min);
    let high = color.into_iter().fold(f64::NEG_INFINITY, f64::max);
    if low < 0.0 {
        color = color.map(|v| light + (v - light) * light / (light - low));
    }
    if high > 1.0 {
        let high = color.into_iter().fold(f64::NEG_INFINITY, f64::max);
        if high > 1.0 {
            color = color.map(|v| light + (v - light) * (1.0 - light) / (high - light));
        }
    }
    color
}
fn with_saturation(color: Rgb, strength: f64) -> Rgb {
    let extent = saturation(color);
    let low = color.into_iter().fold(1.0, f64::min);
    if extent == 0.0 {
        [0.0; 3]
    } else {
        color.map(|v| (v - low) * strength / extent)
    }
}
fn burn(b: f64, f: f64) -> f64 {
    if b == 1.0 {
        1.0
    } else if f == 0.0 {
        0.0
    } else {
        1.0 - ((1.0 - b) / f).min(1.0)
    }
}
fn dodge(b: f64, f: f64) -> f64 {
    if b == 0.0 {
        0.0
    } else if f == 1.0 {
        1.0
    } else {
        (b / (1.0 - f)).min(1.0)
    }
}
fn hard_light(b: f64, f: f64) -> f64 {
    if f <= 0.5 {
        2.0 * b * f
    } else {
        1.0 - 2.0 * (1.0 - b) * (1.0 - f)
    }
}
fn soft_light(b: f64, f: f64) -> f64 {
    if f <= 0.5 {
        b - (1.0 - 2.0 * f) * b * (1.0 - b)
    } else {
        let d = if b <= 0.25 {
            ((16.0 * b - 12.0) * b + 4.0) * b
        } else {
            b.sqrt()
        };
        b + (2.0 * f - 1.0) * (d - b)
    }
}

impl BlendMode {
    fn mix(self, b: Rgb, f: Rgb) -> Rgb {
        match self {
            Self::DarkerColor => {
                if luminance(f) < luminance(b) {
                    f
                } else {
                    b
                }
            }
            Self::LighterColor => {
                if luminance(f) > luminance(b) {
                    f
                } else {
                    b
                }
            }
            Self::Hue => with_luminance(with_saturation(f, saturation(b)), luminance(b)),
            Self::Saturation => with_luminance(with_saturation(b, saturation(f)), luminance(b)),
            Self::Color => with_luminance(f, luminance(b)),
            Self::Luminosity => with_luminance(b, luminance(f)),
            _ => std::array::from_fn(|i| self.channel(b[i], f[i])),
        }
    }

    fn channel(self, b: f64, f: f64) -> f64 {
        match self {
            Self::Screen => b + f - b * f,
            Self::Darken => b.min(f),
            Self::Multiply => b * f,
            Self::ColorBurn => burn(b, f),
            Self::LinearBurn => (b + f - 1.0).max(0.0),
            Self::Lighten => b.max(f),
            Self::ColorDodge => dodge(b, f),
            Self::LinearDodge => (b + f).min(1.0),
            Self::Overlay => hard_light(f, b),
            Self::SoftLight => soft_light(b, f),
            Self::HardLight => hard_light(b, f),
            Self::VividLight => {
                if f <= 0.5 {
                    burn(b, 2.0 * f)
                } else {
                    dodge(b, 2.0 * f - 1.0)
                }
            }
            Self::LinearLight => (b + 2.0 * f - 1.0).clamp(0.0, 1.0),
            Self::PinLight => {
                if f <= 0.5 {
                    b.min(2.0 * f)
                } else {
                    b.max(2.0 * f - 1.0)
                }
            }
            Self::Difference => (b - f).abs(),
            Self::Exclusion => b + f - 2.0 * b * f,
            Self::Hypotenuse => (b * b + f * f).sqrt().min(1.0),
            Self::Geometric => (b * f).sqrt(),
            _ => f,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_limits_color_and_alpha_operators() {
        let bg = RgbaImage::from_pixel(2, 1, Rgba([64, 0, 0, 255]));
        let fg = RgbaImage::from_pixel(2, 1, Rgba([0, 64, 0, 255]));
        let mask = RgbaImage::from_raw(2, 1, vec![0, 0, 0, 255, 255, 255, 255, 255]).unwrap();
        let mut merge = Merge {
            mode: BlendMode::Normal,
            operator: Operator::Over,
            additive: 0.0,
            alpha_gain: 1.0,
            burn_in: 0.0,
            blend: 1.0,
        };
        let output = merge.render(&bg, &fg, Some(&mask));
        assert_eq!(*output.get_pixel(0, 0), *bg.get_pixel(0, 0));
        assert_eq!(*output.get_pixel(1, 0), *fg.get_pixel(1, 0));
        merge.mode = BlendMode::Screen;
        assert_eq!(
            merge.render(&bg, &fg, None).get_pixel(0, 0).0,
            [64, 64, 0, 255]
        );
        merge.operator = Operator::Stencil;
        let alpha_mask = RgbaImage::from_raw(2, 1, vec![255, 255, 255, 0, 0, 0, 0, 255]).unwrap();
        let output = merge.render(&bg, &fg, Some(&alpha_mask));
        assert_eq!(*output.get_pixel(0, 0), *bg.get_pixel(0, 0));
        assert_eq!(output.get_pixel(1, 0).0, [0; 4]);
    }
}
