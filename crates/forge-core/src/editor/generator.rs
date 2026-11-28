use std::f64::consts::PI;

use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
}

impl Frame {
    pub(crate) fn validate(self) -> Result<()> {
        if !(1..=8192).contains(&self.width)
            || !(1..=8192).contains(&self.height)
            || u64::from(self.width) * u64::from(self.height) > 16_777_216
        {
            return Err(Error::Invalid(
                "Frame supports up to 8192 pixels per edge and 16,777,216 pixels",
            ));
        }
        Ok(())
    }
}

type Color = [u8; 4];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Stop {
    pub position: u8,
    pub color: Color,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Background {
    Solid {
        color: Color,
    },
    Horizontal {
        start: Color,
        end: Color,
    },
    Vertical {
        start: Color,
        end: Color,
    },
    FourCorner {
        top_left: Color,
        top_right: Color,
        bottom_left: Color,
        bottom_right: Color,
    },
    Gradient {
        angle: u16,
        stops: Vec<Stop>,
    },
}

impl Background {
    pub(crate) fn validate(&self) -> Result<()> {
        if let Self::Gradient { angle, stops } = self
            && (*angle >= 360
                || !(2..=12).contains(&stops.len())
                || stops.iter().any(|stop| stop.position > 100)
                || stops
                    .windows(2)
                    .any(|pair| pair[0].position > pair[1].position))
        {
            return Err(Error::Invalid(
                "Use an angle from 0 to 359 degrees and two to twelve ordered gradient stops",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Generator {
    pub frame: Frame,
    pub background: Option<Background>,
}

impl Generator {
    pub(crate) fn name(&self) -> &'static str {
        if self.background.is_some() {
            "Background.png"
        } else {
            "Frame.png"
        }
    }

    #[cfg(test)]
    fn png(&self) -> Result<Vec<u8>> {
        super::encode_output(self.pixels()?, super::OutputFormat::Png, || Ok(()))
    }

    pub(crate) fn pixels(&self) -> Result<RgbaImage> {
        self.frame.validate()?;
        let Frame { width, height } = self.frame;
        let pixels = match &self.background {
            None => RgbaImage::new(width, height),
            Some(Background::Solid { color }) => RgbaImage::from_pixel(width, height, Rgba(*color)),
            Some(background) => {
                background.validate()?;
                let shader = Shader::from(background);
                let dx = f64::from(width.saturating_sub(1).max(1));
                let dy = f64::from(height.saturating_sub(1).max(1));
                RgbaImage::from_fn(width, height, |x, y| {
                    Rgba(shader.pixel(f64::from(x) / dx, f64::from(y) / dy))
                })
            }
        };
        Ok(pixels)
    }
}

type Sample = [f64; 4];

fn sample([r, g, b, a]: Color) -> Sample {
    let alpha = f64::from(a) / 255.0;
    [
        f64::from(r) * alpha,
        f64::from(g) * alpha,
        f64::from(b) * alpha,
        f64::from(a),
    ]
}

fn mix(start: Sample, end: Sample, t: f64) -> Sample {
    std::array::from_fn(|channel| start[channel] + (end[channel] - start[channel]) * t)
}

enum Shader {
    Linear {
        x: f64,
        y: f64,
        stops: Vec<(f64, Sample)>,
    },
    Corners {
        top: [Sample; 2],
        bottom: [Sample; 2],
    },
}

impl Shader {
    fn from(background: &Background) -> Self {
        let linear = |x, y, start, end| Self::Linear {
            x,
            y,
            stops: vec![(0.0, sample(start)), (1.0, sample(end))],
        };
        match background {
            Background::Solid { color } => linear(1.0, 0.0, *color, *color),
            Background::Horizontal { start, end } => linear(1.0, 0.0, *start, *end),
            Background::Vertical { start, end } => linear(0.0, 1.0, *start, *end),
            Background::FourCorner {
                top_left,
                top_right,
                bottom_left,
                bottom_right,
            } => Self::Corners {
                top: [sample(*top_left), sample(*top_right)],
                bottom: [sample(*bottom_left), sample(*bottom_right)],
            },
            Background::Gradient { angle, stops } => {
                let radians = f64::from(*angle) * PI / 180.0;
                let (y, x) = radians.sin_cos();
                let span = x.abs() + y.abs();
                Self::Linear {
                    x: x / span,
                    y: y / span,
                    stops: stops
                        .iter()
                        .map(|stop| (f64::from(stop.position) / 100.0, sample(stop.color)))
                        .collect(),
                }
            }
        }
    }

    fn pixel(&self, x: f64, y: f64) -> Color {
        let [r, g, b, a] = match self {
            Self::Corners { top, bottom } => {
                mix(mix(top[0], top[1], x), mix(bottom[0], bottom[1], x), y)
            }
            Self::Linear {
                x: dx,
                y: dy,
                stops,
            } => {
                let t = (x - 0.5) * dx + (y - 0.5) * dy + 0.5;
                let next = stops.partition_point(|stop| stop.0 <= t + f64::EPSILON);
                if next == 0 {
                    stops[0].1
                } else if next == stops.len() {
                    stops[next - 1].1
                } else {
                    let (left, start) = stops[next - 1];
                    let (right, end) = stops[next];
                    mix(start, end, ((t - left) / (right - left)).clamp(0.0, 1.0))
                }
            }
        };
        let alpha = a.round() as u8;
        if alpha == 0 {
            return [0; 4];
        }
        let channel = |value: f64| (value * 255.0 / a).round() as u8;
        [channel(r), channel(g), channel(b), alpha]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render(background: Option<Background>) -> RgbaImage {
        let generator = Generator {
            frame: Frame {
                width: 3,
                height: 3,
            },
            background,
        };
        image::load_from_memory(&generator.png().unwrap())
            .unwrap()
            .into_rgba8()
    }

    #[test]
    fn generators_fill_the_frame_and_keep_alpha() {
        let red = [255, 0, 0, 255];
        let transparent_blue = [0, 0, 255, 0];
        let green = [0, 128, 0, 255];
        let white = [255; 4];
        let horizontal = render(Some(Background::Horizontal {
            start: red,
            end: transparent_blue,
        }));
        assert_eq!(horizontal.get_pixel(0, 2).0, red);
        assert_eq!(horizontal.get_pixel(1, 2).0, [255, 0, 0, 128]);
        assert_eq!(horizontal.get_pixel(2, 2).0, [0; 4]);
        let vertical = render(Some(Background::Vertical {
            start: red,
            end: green,
        }));
        assert_eq!(vertical.get_pixel(2, 0).0, red);
        assert_eq!(vertical.get_pixel(2, 2).0, green);
        let corners = render(Some(Background::FourCorner {
            top_left: red,
            top_right: green,
            bottom_left: white,
            bottom_right: transparent_blue,
        }));
        assert_eq!(corners.get_pixel(0, 0).0, red);
        assert_eq!(corners.get_pixel(2, 0).0, green);
        assert_eq!(corners.get_pixel(0, 2).0, white);
        assert_eq!(corners.get_pixel(2, 2).0, [0; 4]);
        let gradient = render(Some(Background::Gradient {
            angle: 90,
            stops: vec![
                Stop {
                    position: 0,
                    color: red,
                },
                Stop {
                    position: 50,
                    color: green,
                },
                Stop {
                    position: 100,
                    color: white,
                },
            ],
        }));
        assert_eq!(gradient.get_pixel(2, 1).0, green);
        assert_eq!(gradient.get_pixel(0, 2).0, white);
        assert_eq!(render(None).into_raw(), vec![0; 3 * 3 * 4]);
    }
}
