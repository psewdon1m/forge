use image::{ImageBuffer, Pixel, Primitive, Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Filter {
    Box,
    Bartlett,
    MultiBox,
    Gaussian,
    #[default]
    FastGaussian,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Blur {
    filter: Filter,
    channels: [bool; 4],
    lock_xy: bool,
    size_x: f32,
    size_y: f32,
    passes: u8,
    blend: f32,
}

impl Default for Blur {
    fn default() -> Self {
        Self {
            filter: Filter::FastGaussian,
            channels: [true; 4],
            lock_xy: true,
            size_x: 1.,
            size_y: 1.,
            passes: 4,
            blend: 1.,
        }
    }
}

impl Blur {
    pub(crate) fn preview(mut self, scale: f64) -> Self {
        self.size_x *= scale as f32;
        self.size_y *= scale as f32;
        self
    }

    pub(crate) fn validate(self) -> Result<()> {
        if !(0. ..=256.).contains(&self.size_x)
            || !(0. ..=256.).contains(&self.size_y)
            || !(1..=6).contains(&self.passes)
            || !(0. ..=1.).contains(&self.blend)
        {
            return Err(Error::Invalid("Blur settings exceed the supported range"));
        }
        Ok(())
    }

    fn sizes(self) -> [f32; 2] {
        [
            self.size_x,
            if self.lock_xy {
                self.size_x
            } else {
                self.size_y
            },
        ]
    }

    pub(crate) fn active(self) -> bool {
        self.blend > 0. && self.channels.contains(&true) && self.sizes().iter().any(|&s| s > 0.)
    }

    pub(crate) fn render(self, image: RgbaImage) -> RgbaImage {
        self.render_samples(image, |sample| f32::from(sample) / 255., byte)
    }

    pub(crate) fn render_float(self, image: Rgba32FImage) -> Rgba32FImage {
        self.render_samples(image, |sample| sample, |sample| sample)
    }

    fn render_samples<T: Primitive>(
        self,
        mut image: ImageBuffer<Rgba<T>, Vec<T>>,
        unpack: impl Fn(T) -> f32,
        pack: impl Fn(f32) -> T,
    ) -> ImageBuffer<Rgba<T>, Vec<T>>
    where
        Rgba<T>: Pixel<Subpixel = T>,
    {
        let width = image.width() as usize;
        let height = image.height() as usize;
        if !self.active() || width == 0 || height == 0 {
            return image;
        }
        let [size_x, size_y] = self.sizes();
        let horizontal = AxisFilter::new(self, size_x, width);
        let vertical = AxisFilter::new(self, size_y, height);
        let filter = |samples: &mut [f32]| {
            horizontal.apply(samples, width, height, false);
            vertical.apply(samples, width, height, true);
        };
        let opaque = image.pixels().all(|pixel| unpack(pixel[3]) == 1.);
        let alpha = (!opaque).then(|| {
            let mut samples: Vec<_> = image.pixels().map(|p| unpack(p[3])).collect();
            filter(&mut samples);
            samples
        });
        let mut samples = Vec::new();
        for (channel, enabled) in self.channels[..3].iter().enumerate() {
            if !enabled {
                continue;
            }
            samples.clear();
            samples.extend(image.pixels().map(|p| unpack(p[channel]) * unpack(p[3])));
            filter(&mut samples);
            for (i, pixel) in image.pixels_mut().enumerate() {
                let input_color = unpack(pixel[channel]);
                let input_alpha = unpack(pixel[3]);
                let blurred_alpha = alpha.as_ref().map_or(1., |alpha| alpha[i]);
                let value = if self.channels[3] {
                    let mixed = mix(input_alpha, blurred_alpha, self.blend);
                    unassociate(
                        mix(input_color * input_alpha, samples[i], self.blend),
                        mixed,
                    )
                } else {
                    mix(
                        input_color,
                        unassociate(samples[i], blurred_alpha),
                        self.blend,
                    )
                };
                pixel[channel] = pack(value);
            }
        }
        if self.channels[3]
            && let Some(alpha) = alpha
        {
            for (pixel, blurred) in image.pixels_mut().zip(alpha) {
                pixel[3] = pack(mix(unpack(pixel[3]), blurred, self.blend));
            }
        }
        image
    }
}

fn mix(a: f32, b: f32, weight: f32) -> f32 {
    a + (b - a) * weight
}
fn byte(value: f32) -> u8 {
    (value.clamp(0., 1.) * 255.).round() as u8
}
fn unassociate(value: f32, alpha: f32) -> f32 {
    if alpha > f32::EPSILON {
        value / alpha
    } else {
        0.
    }
}

pub(super) fn feather_mask(mask: &mut [u8], width: usize, height: usize, size: f32) {
    if size <= 0. {
        return;
    }
    let settings = Blur::default();
    let mut coverage: Vec<_> = mask.iter().map(|&byte| f32::from(byte) / 255.).collect();
    AxisFilter::new(settings, size, width).apply(&mut coverage, width, height, false);
    AxisFilter::new(settings, size, height).apply(&mut coverage, width, height, true);
    for (target, value) in mask.iter_mut().zip(coverage) {
        *target = byte(value);
    }
}

enum AxisFilter {
    Identity,
    Boxes { radius: f32, passes: u8 },
    Gaussian { weights: Vec<f32>, length: usize },
    Recursive { feedback: f32 },
}

impl AxisFilter {
    fn new(settings: Blur, radius: f32, length: usize) -> Self {
        if radius <= f32::EPSILON || length <= 1 {
            return Self::Identity;
        }
        match settings.filter {
            Filter::Box => Self::Boxes { radius, passes: 1 },
            Filter::Bartlett => Self::Boxes {
                radius: radius * 0.5,
                passes: 2,
            },
            Filter::MultiBox => Self::Boxes {
                radius: radius / f32::from(settings.passes).sqrt(),
                passes: settings.passes,
            },
            Filter::Gaussian => {
                let sigma = radius * 0.5;
                // A coarse grid keeps the Gaussian kernel bounded at wide radii.
                let stride = ((sigma / 4.) as usize).max(1);
                let reduced = length.div_ceil(stride).max(length.min(16));
                let scale = length as f32 / reduced as f32;
                Self::Gaussian {
                    weights: gaussian_weights(sigma / scale),
                    length: reduced,
                }
            }
            Filter::FastGaussian => {
                // Two symmetric recursive passes with the variance of the Gaussian filter.
                let variance = radius * radius / 8.;
                let feedback = variance / (variance + 1. + (2. * variance + 1.).sqrt());
                Self::Recursive { feedback }
            }
        }
    }

    fn apply(&self, samples: &mut [f32], width: usize, height: usize, vertical: bool) {
        if matches!(self, Self::Identity) {
            return;
        }
        let (lines, length, offset, stride) = if vertical {
            (width, height, 1, width)
        } else {
            (height, width, width, 1)
        };
        let mut values = vec![0.; length];
        let mut scratch = vec![0.; length];
        let mut reduced = Vec::new();
        let mut filtered = Vec::new();
        for line in 0..lines {
            let indices = (0..length).map(|i| line * offset + i * stride);
            for (value, i) in values.iter_mut().zip(indices.clone()) {
                *value = samples[i];
            }
            match self {
                Self::Identity => {}
                Self::Boxes { radius, passes } => {
                    for _ in 0..*passes {
                        box_line(&values, &mut scratch, *radius);
                        std::mem::swap(&mut values, &mut scratch);
                    }
                }
                Self::Gaussian { weights, length } if *length == values.len() => {
                    gaussian_line(&values, &mut scratch, weights);
                    std::mem::swap(&mut values, &mut scratch);
                }
                Self::Gaussian { weights, length } => {
                    reduced.resize(*length, 0.);
                    filtered.resize(*length, 0.);
                    reduce_line(&values, &mut reduced);
                    gaussian_line(&reduced, &mut filtered, weights);
                    expand_line(&filtered, &mut values);
                }
                Self::Recursive { feedback } => {
                    recursive_line(&mut values, *feedback);
                    recursive_line(&mut values, *feedback);
                }
            }
            for (i, value) in indices.zip(&values) {
                samples[i] = *value;
            }
        }
    }
}

fn box_line(input: &[f32], output: &mut [f32], radius: f32) {
    let whole = radius as isize;
    let fraction = f64::from(radius.fract());
    let weight = f64::from(radius) * 2. + 1.;
    let at = |i: isize| f64::from(input[i.clamp(0, input.len() as isize - 1) as usize]);
    let mut sum: f64 = (-whole..=whole).map(at).sum();
    for (i, dest) in output.iter_mut().enumerate() {
        let i = i as isize;
        let after = at(i + whole + 1);
        let extra = fraction * (at(i - whole - 1) + after);
        *dest = ((sum + extra) / weight) as f32;
        sum += after - at(i - whole);
    }
}

fn gaussian_weights(sigma: f32) -> Vec<f32> {
    let radius = (sigma * 3.).ceil() as isize;
    let mut weights: Vec<_> = (-radius..=radius)
        .map(|i| (-0.5 * (i as f32 / sigma).powi(2)).exp())
        .collect();
    let total: f32 = weights.iter().sum();
    for weight in &mut weights {
        *weight /= total;
    }
    weights
}

fn gaussian_line(input: &[f32], output: &mut [f32], weights: &[f32]) {
    let radius = weights.len() / 2;
    let last = input.len() - 1;
    for (i, dest) in output.iter_mut().enumerate() {
        *dest = if i >= radius && i + radius <= last {
            input[i - radius..=i + radius]
                .iter()
                .zip(weights)
                .map(|(value, weight)| value * weight)
                .sum()
        } else {
            weights
                .iter()
                .enumerate()
                .map(|(k, weight)| input[(i + k).saturating_sub(radius).min(last)] * weight)
                .sum()
        };
    }
}

fn reduce_line(input: &[f32], output: &mut [f32]) {
    let scale = input.len() as f64 / output.len() as f64;
    for (i, dest) in output.iter_mut().enumerate() {
        let start = i as f64 * scale;
        let end = (i + 1) as f64 * scale;
        let mut area = 0.;
        for (j, value) in input
            .iter()
            .enumerate()
            .take(end.ceil() as usize)
            .skip(start as usize)
        {
            let width = (end.min((j + 1) as f64) - start.max(j as f64)).max(0.);
            area += f64::from(*value) * width;
        }
        *dest = (area / scale) as f32;
    }
}

fn expand_line(input: &[f32], output: &mut [f32]) {
    let scale = input.len() as f32 / output.len() as f32;
    for (i, dest) in output.iter_mut().enumerate() {
        let position = ((i as f32 + 0.5) * scale - 0.5).clamp(0., (input.len() - 1) as f32);
        let left = position as usize;
        *dest = mix(
            input[left],
            input[(left + 1).min(input.len() - 1)],
            position.fract(),
        );
    }
}

fn recursive_line(values: &mut [f32], feedback: f32) {
    let edge = values[values.len() - 1];
    let mut previous = values[0];
    for value in values.iter_mut() {
        previous = mix(*value, previous, feedback);
        *value = previous;
    }
    let last = values.last_mut().expect("A blur line contains pixels");
    *last = (*last + feedback * edge) / (1. + feedback);
    previous = *last;
    let remaining = values.len() - 1;
    for value in values[..remaining].iter_mut().rev() {
        previous = mix(*value, previous, feedback);
        *value = previous;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;
    use std::collections::HashSet;

    #[test]
    fn kernels_are_distinct_and_do_not_pull_rgb_from_transparent_pixels() {
        let mut input = RgbaImage::from_pixel(19, 5, Rgba([255, 0, 0, 0]));
        input.put_pixel(9, 2, Rgba([0, 0, 255, 255]));
        let mut curves = HashSet::new();
        for filter in [
            Filter::Box,
            Filter::Bartlett,
            Filter::MultiBox,
            Filter::Gaussian,
            Filter::FastGaussian,
        ] {
            let settings = Blur {
                filter,
                size_x: 3.,
                size_y: 0.,
                lock_xy: false,
                ..Blur::default()
            };
            let output = settings.render(input.clone());
            assert_eq!(output.dimensions(), input.dimensions());
            let [r, g, b, a] = output.get_pixel(8, 2).0;
            assert_eq!([r, g, b], [0, 0, 255]);
            assert!(a > 0);
            assert_eq!(output.get_pixel(9, 1)[3], 0);
            curves.insert(
                (0..19)
                    .map(|x| output.get_pixel(x, 2)[3])
                    .collect::<Vec<_>>(),
            );
        }
        assert_eq!(curves.len(), 5);
    }

    #[test]
    fn blend_channel_mask_and_wide_gaussian_preserve_expected_values() {
        let flat = RgbaImage::from_pixel(121, 53, Rgba([40, 80, 120, 160]));
        let settings = Blur {
            filter: Filter::Gaussian,
            size_x: 128.,
            ..Blur::default()
        };
        assert_eq!(settings.render(flat.clone()), flat);

        let mut input = RgbaImage::from_pixel(5, 3, Rgba([0, 40, 80, 255]));
        input.put_pixel(2, 1, Rgba([255, 120, 0, 255]));
        let box_blur = Blur {
            filter: Filter::Box,
            channels: [true, false, false, false],
            blend: 0.5,
            ..Blur::default()
        };
        assert_eq!(
            box_blur.render(input.clone()).get_pixel(2, 1).0,
            [142, 120, 0, 255]
        );
        assert_eq!(
            Blur {
                blend: 0.,
                ..box_blur
            }
            .render(input.clone()),
            input
        );
    }
}
