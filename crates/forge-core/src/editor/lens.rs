use image::{ImageBuffer, Pixel, Primitive, Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use super::transform::sample;
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lens {
    distortion: f64,
    squeeze: f64,
    curvature_x: f64,
    curvature_y: f64,
}

impl Lens {
    pub(crate) fn validate(self) -> Result<()> {
        if !(0.5..=2.).contains(&self.squeeze)
            || [self.distortion, self.curvature_x, self.curvature_y]
                .into_iter()
                .any(|value| !(-1.0..=1.0).contains(&value))
        {
            return Err(Error::Invalid("Lens settings exceed the supported range"));
        }
        Ok(())
    }

    pub(crate) fn active(self) -> bool {
        self.distortion != 0.
            || self.squeeze != 1.
            || self.curvature_x != 0.
            || self.curvature_y != 0.
    }

    pub(crate) fn render(self, input: RgbaImage) -> RgbaImage {
        self.map_pixels(input, |values| values.map(|value| value.round() as u8))
    }

    pub(crate) fn render_float(self, input: Rgba32FImage) -> Rgba32FImage {
        self.map_pixels(input, |values| values.map(|value| value as f32))
    }

    fn map_pixels<T>(
        self,
        input: ImageBuffer<Rgba<T>, Vec<T>>,
        pack: impl Fn([f64; 4]) -> [T; 4],
    ) -> ImageBuffer<Rgba<T>, Vec<T>>
    where
        T: Primitive + Into<f64>,
        Rgba<T>: Pixel<Subpixel = T>,
    {
        let (width, height) = input.dimensions();
        let (w, h) = (f64::from(width), f64::from(height));
        ImageBuffer::from_fn(width, height, |x, y| {
            let px = ((f64::from(x) + 0.5) * 2. / w - 1.) / self.squeeze;
            let py = (f64::from(y) + 0.5) * 2. / h - 1.;
            let radial = 1. + self.distortion * (px * px + py * py) / 2.;
            let (u, v) = (
                px * (radial + self.curvature_x * py * py),
                py * (radial + self.curvature_y * px * px),
            );
            if u.abs().max(v.abs()) > 1. {
                return Rgba(pack([0.; 4]));
            }
            let sx = ((u + 1.) * w / 2. - 0.5).clamp(0., w - 1.);
            let sy = ((v + 1.) * h / 2. - 0.5).clamp(0., h - 1.);
            Rgba(pack(sample(&input, sx, sy, |values| {
                values.map(Into::into)
            })))
        })
    }
}
