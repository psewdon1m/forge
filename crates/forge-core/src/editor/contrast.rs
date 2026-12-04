use image::{Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

type Rgba = [f32; 4];

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Direction {
    #[default]
    Forward,
    Reverse,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contrast {
    channels: [bool; 4],
    gain: f32,
    lift: f32,
    gamma: f32,
    contrast: f32,
    brightness: f32,
    saturation: f32,
    low: f32,
    high: f32,
    direction: Direction,
    clip_black: bool,
    clip_white: bool,
    pre_divide: bool,
}

impl Default for Contrast {
    fn default() -> Self {
        Self {
            channels: [true, true, true, false],
            gain: 1.,
            lift: 0.,
            gamma: 1.,
            contrast: 0.,
            brightness: 0.,
            saturation: 1.,
            low: 0.,
            high: 1.,
            direction: Direction::Forward,
            clip_black: false,
            clip_white: false,
            pre_divide: false,
        }
    }
}

impl Contrast {
    pub(crate) fn validate(self) -> Result<()> {
        let reverse = self.direction == Direction::Reverse;
        if !(if reverse { 0.01 } else { 0. }..=4.).contains(&self.gain)
            || !(-1. ..=if reverse { 0.99 } else { 1. }).contains(&self.lift)
            || !(0.1..=4.).contains(&self.gamma)
            || !(-3. ..=3.).contains(&self.contrast)
            || !(-1. ..=1.).contains(&self.brightness)
            || !(if reverse { 0.01 } else { 0. }..=3.).contains(&self.saturation)
            || !(0. ..=1.).contains(&self.low)
            || !(0. ..=1.).contains(&self.high)
            || self.high - self.low < 0.000_99
        {
            return Err(Error::Invalid(
                "Contrast settings exceed the supported range",
            ));
        }
        Ok(())
    }

    pub(crate) fn active(self) -> bool {
        self.channels.contains(&true)
            && (self.gain != 1.
                || self.lift != 0.
                || self.gamma != 1.
                || self.contrast != 0.
                || self.brightness != 0.
                || self.low != 0.
                || self.high != 1.
                || self.clip_black
                || self.clip_white
                || (self.channels[..3].contains(&true) && self.saturation != 1.))
    }

    pub(crate) fn render(operations: &[Self], mut image: RgbaImage) -> RgbaImage {
        let operations: Vec<_> = operations.iter().copied().map(Operation::new).collect();
        for pixel in image.pixels_mut() {
            let mut value = pixel.0.map(|channel| f32::from(channel) / 255.);
            for operation in &operations {
                value = operation.apply(value);
            }
            pixel.0 = value.map(|channel| (channel.clamp(0., 1.) * 255.).round() as u8);
        }
        image
    }

    pub(crate) fn render_float(operations: &[Self], mut image: Rgba32FImage) -> Rgba32FImage {
        let operations: Vec<_> = operations.iter().copied().map(Operation::new).collect();
        for pixel in image.pixels_mut() {
            for operation in &operations {
                pixel.0 = operation.apply(pixel.0);
            }
        }
        image
    }
}

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];
const HEADROOM: f32 = 1e12;

struct Operation {
    settings: Contrast,
    slope: f32,
    exponent: f32,
    span: f32,
    luma_weight: f32,
}

impl Operation {
    fn new(settings: Contrast) -> Self {
        let luma_weight = LUMA
            .iter()
            .zip(settings.channels)
            .filter_map(|(weight, on)| on.then_some(weight))
            .sum();
        Self {
            slope: settings.contrast.exp2(),
            exponent: settings.gamma.recip(),
            span: settings.high - settings.low,
            luma_weight,
            settings,
        }
    }

    fn each(&self, pixel: &mut Rgba, map: impl Fn(f32) -> f32) {
        for (value, enabled) in pixel.iter_mut().zip(self.settings.channels) {
            if enabled {
                *value = map(*value).clamp(-HEADROOM, HEADROOM);
            }
        }
    }

    fn saturation(&self, rgb: &mut Rgba, reverse: bool) {
        let saturation = self.settings.saturation;
        if self.luma_weight == 0. || saturation == 1. {
            return;
        }
        let mut gray: f32 = LUMA
            .iter()
            .zip(*rgb)
            .map(|(weight, value)| weight * value)
            .sum();
        let factor = if reverse {
            let untouched: f32 = LUMA
                .iter()
                .zip(*rgb)
                .zip(self.settings.channels)
                .filter_map(|((weight, value), on)| (!on).then_some(weight * value))
                .sum();
            let missing = 1. - saturation;
            gray = (gray - missing * untouched) / (saturation + missing * self.luma_weight);
            saturation.recip()
        } else {
            saturation
        };
        for (value, enabled) in rgb[..3].iter_mut().zip(self.settings.channels) {
            if enabled {
                *value = (gray + (*value - gray) * factor).clamp(-HEADROOM, HEADROOM);
            }
        }
    }

    fn apply(&self, mut pixel: Rgba) -> Rgba {
        let settings = self.settings;
        let old_alpha = pixel[3];
        let reverse = settings.direction == Direction::Reverse;
        if settings.pre_divide {
            for (value, enabled) in pixel[..3].iter_mut().zip(settings.channels) {
                if enabled && old_alpha > 0. {
                    *value = (*value / old_alpha).clamp(-HEADROOM, HEADROOM);
                }
            }
        }
        if reverse {
            self.each(&mut pixel, |x| x * self.span + settings.low);
            self.saturation(&mut pixel, true);
            self.each(&mut pixel, |x| {
                let contrast = (x - settings.brightness - 0.5) / self.slope + 0.5;
                let gamma = signed_gamma(contrast, settings.gamma);
                (gamma - settings.lift) / ((1. - settings.lift) * settings.gain)
            });
        } else {
            self.each(&mut pixel, |x| {
                let lifted = x * settings.gain * (1. - settings.lift) + settings.lift;
                let gamma = signed_gamma(lifted, self.exponent);
                (gamma - 0.5) * self.slope + 0.5 + settings.brightness
            });
            self.saturation(&mut pixel, false);
            self.each(&mut pixel, |x| (x - settings.low) / self.span);
        }
        self.each(&mut pixel, |x| {
            let x = if settings.clip_black { x.max(0.) } else { x };
            if settings.clip_white { x.min(1.) } else { x }
        });
        if settings.pre_divide {
            let alpha = pixel[3].max(0.);
            for (value, enabled) in pixel[..3].iter_mut().zip(settings.channels) {
                if enabled {
                    *value = (*value * alpha).clamp(-HEADROOM, HEADROOM);
                }
            }
        }
        pixel
    }
}

fn signed_gamma(value: f32, exponent: f32) -> f32 {
    if exponent == 1. {
        value
    } else {
        value.abs().powf(exponent).copysign(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn reverse_restores_masked_channels_and_alpha_without_intermediate_encoding() {
        let forward = Contrast {
            channels: [true, false, true, true],
            gain: 1.35,
            lift: -0.12,
            gamma: 1.11,
            contrast: 0.8,
            brightness: 0.12,
            saturation: 0.4,
            low: 0.14,
            high: 0.86,
            ..Contrast::default()
        };
        let reverse = Contrast {
            direction: Direction::Reverse,
            ..forward
        };
        forward.validate().unwrap();
        reverse.validate().unwrap();
        let image = RgbaImage::from_pixel(1, 1, Rgba([15, 155, 244, 128]));
        assert_eq!(Contrast::render(&[forward, reverse], image.clone()), image);
    }

    #[test]
    fn black_and_white_clipping_discard_only_the_selected_out_of_range_values() {
        let forward = Contrast {
            channels: [true, false, true, false],
            contrast: 1.,
            ..Contrast::default()
        };
        let reverse = Contrast {
            direction: Direction::Reverse,
            ..forward
        };
        let image = RgbaImage::from_pixel(1, 1, Rgba([16, 80, 225, 128]));
        assert_eq!(Contrast::render(&[forward, reverse], image.clone()), image);
        for (clip_black, clip_white, expected) in [
            (true, false, [64, 80, 225, 128]),
            (false, true, [16, 80, 191, 128]),
        ] {
            let clipped = Contrast {
                clip_black,
                clip_white,
                ..forward
            };
            assert_eq!(
                Contrast::render(&[clipped, reverse], image.clone())
                    .get_pixel(0, 0)
                    .0,
                expected
            );
        }
    }

    #[test]
    fn premultiplied_rgb_is_corrected_between_division_and_multiplication() {
        let settings = Contrast {
            brightness: 0.2,
            pre_divide: true,
            ..Contrast::default()
        };
        let pixel = Operation::new(settings).apply([0.2, 0.1, 0.05, 0.5]);
        for (actual, expected) in pixel.into_iter().zip([0.3, 0.2, 0.15, 0.5]) {
            assert!((actual - expected).abs() < 0.000_001);
        }
        assert_eq!(
            Operation::new(settings).apply([0.2, 0.1, 0.05, 0.]),
            [0.; 4]
        );
    }
}
