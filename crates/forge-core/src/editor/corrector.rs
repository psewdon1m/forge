use image::{ImageBuffer, Pixel, Primitive, Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const BINS: usize = 256;
type Rgb = [f32; 3];
type Curve = [f32; BINS];
type Histogram = [Vec<u64>; 4];

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HistogramMode {
    #[default]
    Keep,
    Equalize,
    Match,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum TintMode {
    Fast,
    Full,
    #[default]
    Better,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tone {
    contrast: f32,
    gain: f32,
    lift: f32,
    gamma: f32,
    brightness: f32,
}

impl Default for Tone {
    fn default() -> Self {
        Self {
            contrast: 1.,
            gain: 1.,
            lift: 0.,
            gamma: 1.,
            brightness: 0.,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Levels {
    input_low: f32,
    input_mid: f32,
    input_high: f32,
    output_low: f32,
    output_high: f32,
}

impl Default for Levels {
    fn default() -> Self {
        Self {
            input_low: 0.,
            input_mid: 1.,
            input_high: 1.,
            output_low: 0.,
            output_high: 1.,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grade {
    hue: f32,
    saturation: f32,
    tint: f32,
    strength: f32,
    tint_mode: TintMode,
    tone: [Tone; 4],
    levels: [Levels; 4],
    suppression: [f32; 6],
    suppression_angle: f32,
}

impl Default for Grade {
    fn default() -> Self {
        Self {
            hue: 0.,
            saturation: 1.,
            tint: 0.,
            strength: 0.,
            tint_mode: TintMode::Better,
            tone: [Tone::default(); 4],
            levels: [Levels::default(); 4],
            suppression: [1.; 6],
            suppression_angle: 0.,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Corrector {
    ranges: [Grade; 4],
    histogram: [HistogramMode; 4],
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorrectorScopes {
    input: Histogram,
    reference: Option<Histogram>,
    output: Histogram,
    curve: [Vec<u8>; 4],
}

fn within(value: f32, low: f32, high: f32) -> bool {
    (low..=high).contains(&value)
}

impl Corrector {
    pub(crate) fn validate(self) -> Result<()> {
        let valid = self.ranges.iter().all(|grade| {
            within(grade.hue, -180., 180.)
                && within(grade.saturation, 0., 3.)
                && within(grade.tint, 0., 360.)
                && within(grade.strength, 0., 1.)
                && within(grade.suppression_angle, -180., 180.)
                && grade.suppression.iter().all(|&x| within(x, 0., 1.))
                && grade.tone.iter().all(|tone| {
                    within(tone.contrast, 0., 4.)
                        && within(tone.gain, 0., 4.)
                        && within(tone.lift, -1., 1.)
                        && within(tone.gamma, 0.1, 4.)
                        && within(tone.brightness, -1., 1.)
                })
                && grade.levels.iter().all(|levels| {
                    within(levels.input_low, 0., 1.)
                        && within(levels.input_high, 0., 1.)
                        && levels.input_high - levels.input_low >= 0.000_9
                        && within(levels.input_mid, 0.1, 4.)
                        && within(levels.output_low, 0., levels.output_high)
                        && within(levels.output_high, 0., 1.)
                })
        });
        if valid {
            Ok(())
        } else {
            Err(Error::Invalid(
                "Corrector settings exceed the supported range",
            ))
        }
    }

    pub(crate) fn uses_reference(self) -> bool {
        self.histogram.contains(&HistogramMode::Match)
    }

    pub(crate) fn active(self, has_reference: bool) -> bool {
        self.ranges.iter().any(Grade::active)
            || self.histogram.contains(&HistogramMode::Equalize)
            || (has_reference && self.uses_reference())
    }

    pub(crate) fn render(
        self,
        image: RgbaImage,
        reference: Option<&RgbaImage>,
        scopes: Option<&mut CorrectorScopes>,
    ) -> RgbaImage {
        self.render_samples(
            image,
            reference,
            scopes,
            |value| f32::from(value) / 255.,
            byte,
        )
    }

    pub(crate) fn render_float(
        self,
        image: Rgba32FImage,
        reference: Option<&Rgba32FImage>,
        scopes: Option<&mut CorrectorScopes>,
    ) -> Rgba32FImage {
        self.render_samples(image, reference, scopes, |value| value, |value| value)
    }

    fn render_samples<T: Primitive>(
        self,
        mut image: ImageBuffer<Rgba<T>, Vec<T>>,
        reference: Option<&ImageBuffer<Rgba<T>, Vec<T>>>,
        scopes: Option<&mut CorrectorScopes>,
        unpack: impl Fn(T) -> f32 + Copy,
        pack: impl Fn(f32) -> T + Copy,
    ) -> ImageBuffer<Rgba<T>, Vec<T>>
    where
        Rgba<T>: Pixel<Subpixel = T>,
    {
        let grades = self
            .ranges
            .map(|grade| grade.active().then(|| Stage::new(grade)));
        let histogram = |image: &ImageBuffer<Rgba<T>, Vec<T>>| {
            histogram(image.pixels().map(|pixel| pixel.0.map(unpack)))
        };
        let reference = reference.map(histogram);
        let input = scopes.as_ref().map(|_| histogram(&image));
        if grades.iter().any(Option::is_some) {
            map_pixels(&mut image, unpack, pack, |rgb| grade_pixel(rgb, &grades));
        }
        let use_histogram = self.histogram.contains(&HistogramMode::Equalize)
            || (reference.is_some() && self.uses_reference());
        let curves = if use_histogram {
            let source = histogram(&image);
            std::array::from_fn(|i| match self.histogram[i] {
                HistogramMode::Keep => None,
                HistogramMode::Equalize => equalize(&source[i]),
                HistogramMode::Match => reference
                    .as_ref()
                    .and_then(|target| match_curve(&source[i], &target[i])),
            })
        } else {
            [None; 4]
        };
        if curves.iter().any(Option::is_some) {
            map_pixels(&mut image, unpack, pack, |rgb| map_histogram(rgb, &curves));
        }
        if let Some(scopes) = scopes {
            scopes.input = input.expect("scope input histogram");
            scopes.reference = reference;
            scopes.output = histogram(&image);
            // Sample a neutral ramp to show the tone response in each channel.
            scopes.curve = std::array::from_fn(|channel| {
                (0..BINS)
                    .map(|index| {
                        let rgb = grade_pixel([index as f32 / 255.; 3], &grades)
                            .map(|x| f32::from(byte(x)) / 255.);
                        let rgb = map_histogram(rgb, &curves);
                        byte(if channel == 0 {
                            luma(rgb)
                        } else {
                            rgb[channel - 1]
                        })
                    })
                    .collect()
            });
        }
        image
    }
}

impl Grade {
    fn active(&self) -> bool {
        self.hue != 0.
            || self.saturation != 1.
            || self.strength != 0.
            || self.tone != [Tone::default(); 4]
            || self.levels != [Levels::default(); 4]
            || self.suppression != [1.; 6]
    }
}

struct Stage {
    grade: Grade,
    tone: Option<[Curve; 3]>,
    tint: Rgb,
}

impl Stage {
    fn new(grade: Grade) -> Self {
        let use_tone = grade.tone != [Tone::default(); 4] || grade.levels != [Levels::default(); 4];
        let tone = use_tone.then(|| {
            std::array::from_fn(|channel| {
                std::array::from_fn(|index| {
                    let x = index as f32 / 255.;
                    let x = tone_value(x, grade.tone[0], grade.levels[0]);
                    tone_value(x, grade.tone[channel + 1], grade.levels[channel + 1])
                })
            })
        });
        Self {
            grade,
            tone,
            tint: hue_rgb(grade.tint / 60.),
        }
    }

    fn apply(&self, mut rgb: Rgb) -> Rgb {
        let grade = self.grade;
        if grade.hue != 0. || grade.saturation != 1. {
            let (hue, chroma, peak) = hue_of(rgb);
            let gray = luma(rgb);
            if grade.hue != 0. && chroma > 0. {
                let hue = hue_rgb(hue + grade.hue / 60.);
                rgb = hue.map(|x| peak - chroma + x * chroma);
                if grade.tint_mode != TintMode::Fast {
                    rgb = set_luma(rgb, gray);
                }
            }
            if grade.saturation != 1. {
                let gray = luma(rgb);
                rgb = rgb.map(|x| gray + (x - gray) * grade.saturation);
                if grade.tint_mode == TintMode::Better {
                    rgb = set_luma(rgb, gray);
                }
            }
        }
        if grade.strength > 0. {
            let gray = luma(rgb);
            rgb = match grade.tint_mode {
                TintMode::Fast => {
                    std::array::from_fn(|i| lerp(rgb[i], self.tint[i], grade.strength * 0.5))
                }
                TintMode::Full | TintMode::Better => {
                    let tint_luma = luma(self.tint);
                    let tinted = std::array::from_fn(|i| {
                        rgb[i] + (self.tint[i] - tint_luma) * grade.strength
                    });
                    if grade.tint_mode == TintMode::Better {
                        set_luma(tinted, gray)
                    } else {
                        tinted
                    }
                }
            };
        }
        rgb = rgb.map(unit);
        if grade.suppression != [1.; 6] {
            let (hue, chroma, _) = hue_of(rgb);
            if chroma > 0. {
                let sector = (hue - grade.suppression_angle / 60.).rem_euclid(6.);
                let index = sector.floor() as usize % 6;
                let keep = lerp(
                    grade.suppression[index],
                    grade.suppression[(index + 1) % 6],
                    sector.fract(),
                );
                let gray = luma(rgb);
                rgb = rgb.map(|x| lerp(gray, x, keep));
            }
        }
        if let Some(tables) = &self.tone {
            rgb = std::array::from_fn(|i| lookup(&tables[i], rgb[i]));
        }
        rgb
    }
}

fn tone_value(x: f32, tone: Tone, levels: Levels) -> f32 {
    let x = (x - 0.5) * tone.contrast + 0.5;
    let x = (x * tone.gain + (1. - x) * tone.lift + tone.brightness)
        .max(0.)
        .powf(1. / tone.gamma);
    let x = unit((x - levels.input_low) / (levels.input_high - levels.input_low))
        .powf(1. / levels.input_mid);
    lerp(levels.output_low, levels.output_high, x)
}

fn grade_pixel(rgb: Rgb, stages: &[Option<Stage>; 4]) -> Rgb {
    let mut result = rgb;
    if stages[1..].iter().any(Option::is_some) {
        let gray = luma(rgb);
        let smooth = |x: f32| {
            let x = unit(x);
            x * x * (3. - 2. * x)
        };
        let shadows = 1. - smooth(gray * 2.);
        let highlights = smooth(gray * 2. - 1.);
        let weights = [shadows, 1. - shadows - highlights, highlights];
        for (stage, weight) in stages[1..].iter().zip(weights) {
            if let Some(stage) = stage
                && weight > 0.
            {
                let adjusted = stage.apply(rgb);
                for i in 0..3 {
                    result[i] += (adjusted[i] - rgb[i]) * weight;
                }
            }
        }
    }
    stages[0]
        .as_ref()
        .map_or(result, |master| master.apply(result))
}

fn unit(x: f32) -> f32 {
    x.clamp(0., 1.)
}
fn byte(x: f32) -> u8 {
    (unit(x) * 255.).round() as u8
}
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
fn luma([r, g, b]: Rgb) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn set_luma(rgb: Rgb, target: f32) -> Rgb {
    let current = luma(rgb);
    let min = rgb.into_iter().fold(f32::INFINITY, f32::min) - current;
    let max = rgb.into_iter().fold(f32::NEG_INFINITY, f32::max) - current;
    let mut scale: f32 = 1.;
    if min < 0. {
        scale = scale.min(target / -min);
    }
    if max > 0. {
        scale = scale.min((1. - target) / max);
    }
    rgb.map(|x| unit(target + (x - current) * scale))
}

fn hue_of([r, g, b]: Rgb) -> (f32, f32, f32) {
    let peak = r.max(g).max(b);
    let chroma = peak - r.min(g).min(b);
    let hue = if chroma <= 0. {
        0.
    } else if peak == r {
        (g - b) / chroma
    } else if peak == g {
        2. + (b - r) / chroma
    } else {
        4. + (r - g) / chroma
    };
    (hue.rem_euclid(6.), chroma, peak)
}

fn hue_rgb(hue: f32) -> Rgb {
    [5., 3., 1.].map(|offset| {
        let phase = (hue + offset).rem_euclid(6.);
        1. - unit(phase.min(4. - phase))
    })
}

fn lookup(curve: &Curve, x: f32) -> f32 {
    let position = unit(x) * 255.;
    let lo = position as usize;
    lerp(curve[lo], curve[(lo + 1).min(255)], position.fract())
}

fn map_pixels<T: Primitive>(
    image: &mut ImageBuffer<Rgba<T>, Vec<T>>,
    unpack: impl Fn(T) -> f32,
    pack: impl Fn(f32) -> T,
    map: impl Fn(Rgb) -> Rgb,
) where
    Rgba<T>: Pixel<Subpixel = T>,
{
    for pixel in image.pixels_mut() {
        let [r, g, b, a] = pixel.0.map(&unpack);
        if a != 0. {
            let rgb = [r, g, b];
            let bounded = rgb.map(unit);
            let adjusted = map(bounded);
            for i in 0..3 {
                pixel.0[i] = pack(adjusted[i] + (rgb[i] - bounded[i]));
            }
        }
    }
}

fn histogram(pixels: impl Iterator<Item = [f32; 4]>) -> Histogram {
    let mut hist = std::array::from_fn(|_| vec![0; BINS]);
    for pixel in pixels {
        let [r, g, b, a] = pixel.map(byte);
        if a == 0 {
            continue;
        }
        let gray = byte(luma([r, g, b].map(|v| f32::from(v) / 255.)));
        for (bins, value) in hist.iter_mut().zip([gray, r, g, b]) {
            bins[usize::from(value)] += u64::from(a);
        }
    }
    hist
}

fn cumulative(bins: &[u64]) -> [u64; BINS] {
    let mut count = 0;
    std::array::from_fn(|i| {
        count += bins[i];
        count
    })
}

fn equalize(source: &[u64]) -> Option<Curve> {
    let first = *source.iter().find(|&&count| count > 0)?;
    let cdf = cumulative(source);
    let span = cdf[255] - first;
    (span > 0).then(|| cdf.map(|value| value.saturating_sub(first) as f32 / span as f32))
}

fn match_curve(source: &[u64], reference: &[u64]) -> Option<Curve> {
    let source = cumulative(source);
    let target = cumulative(reference);
    if source[255] == 0 || target[255] == 0 {
        return None;
    }
    let first = reference.iter().position(|&count| count > 0)?;
    let mut index = first;
    Some(source.map(|mass| {
        // Both populations fit within the Editor pixel limit. Use u128 for the products.
        let quantile = u128::from(mass) * u128::from(target[255]);
        while index < 255 && u128::from(target[index]) * u128::from(source[255]) < quantile {
            index += 1;
        }
        index as f32 / 255.
    }))
}

fn map_histogram(mut rgb: Rgb, curves: &[Option<Curve>; 4]) -> Rgb {
    if let Some(curve) = &curves[0] {
        rgb = set_luma(rgb, lookup(curve, luma(rgb)));
    }
    std::array::from_fn(|i| {
        curves[i + 1]
            .as_ref()
            .map_or(rgb[i], |curve| lookup(curve, rgb[i]))
    })
}
