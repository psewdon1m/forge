use image::{ImageBuffer, Pixel, Primitive, Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use super::{Frame, transform::sample};
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Crop {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
    pub rotation: f64,
}

impl Crop {
    pub(crate) fn validate(self) -> Result<()> {
        if [self.top, self.right, self.bottom, self.left]
            .into_iter()
            .all(|edge| (0.0..=0.95).contains(&edge))
            && self.left + self.right <= 0.95 + 1e-9
            && self.top + self.bottom <= 0.95 + 1e-9
            && (-180.0..=180.0).contains(&self.rotation)
        {
            Ok(())
        } else {
            Err(Error::Invalid("Crop edges or rotation are out of range"))
        }
    }

    fn geometry(self, width: u32, height: u32) -> (Frame, [f64; 2], [f64; 2]) {
        let [width, height] = [f64::from(width), f64::from(height)];
        let (sin, cos) = self.rotation.to_radians().sin_cos();
        let [w, h] = [
            (width * cos.abs() + height * sin.abs() - 1e-7).ceil(),
            (width * sin.abs() + height * cos.abs() - 1e-7).ceil(),
        ];
        let frame = Frame {
            width: (w * (1.0 - self.left - self.right) + 1e-7).floor().max(1.0) as u32,
            height: (h * (1.0 - self.top - self.bottom) + 1e-7).floor().max(1.0) as u32,
        };
        (
            frame,
            [
                (w * self.left + 1e-7).floor() - w / 2.0,
                (h * self.top + 1e-7).floor() - h / 2.0,
            ],
            [sin, cos],
        )
    }

    pub(crate) fn dimensions(self, frame: Frame) -> Frame {
        self.geometry(frame.width, frame.height).0
    }

    pub(crate) fn render(self, input: RgbaImage) -> Result<RgbaImage> {
        self.render_samples(
            input,
            |rgba| rgba.map(f64::from),
            |rgba| rgba.map(|value| value.round() as u8),
        )
    }

    pub(crate) fn render_float(self, input: Rgba32FImage) -> Result<Rgba32FImage> {
        self.render_samples(
            input,
            |rgba| rgba.map(f64::from),
            |rgba| rgba.map(|value| value as f32),
        )
    }

    fn render_samples<T: Primitive + 'static>(
        self,
        input: ImageBuffer<Rgba<T>, Vec<T>>,
        unpack: impl Fn([T; 4]) -> [f64; 4],
        pack: impl Fn([f64; 4]) -> [T; 4],
    ) -> Result<ImageBuffer<Rgba<T>, Vec<T>>>
    where
        Rgba<T>: Pixel<Subpixel = T>,
    {
        if self == Self::default() {
            return Ok(input);
        }
        let (width, height) = input.dimensions();
        let (frame, [left, top], [sin, cos]) = self.geometry(width, height);
        if u64::from(frame.width) * u64::from(frame.height) > 40_000_000 {
            return Err(Error::Limit);
        }
        if self.rotation == 0.0 {
            return Ok(image::imageops::crop_imm(
                &input,
                (left + f64::from(width) / 2.0) as u32,
                (top + f64::from(height) / 2.0) as u32,
                frame.width,
                frame.height,
            )
            .to_image());
        }
        Ok(ImageBuffer::from_fn(frame.width, frame.height, |x, y| {
            let x = f64::from(x) + left + 0.5;
            let y = f64::from(y) + top + 0.5;
            let u = cos * x + sin * y + (f64::from(width) - 1.0) / 2.0;
            let v = -sin * x + cos * y + (f64::from(height) - 1.0) / 2.0;
            Rgba(pack(sample(&input, u, v, &unpack)))
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_and_rotation_keep_output_pixels_and_dimensions() {
        let source = RgbaImage::from_fn(6, 4, |x, y| Rgba([x as u8, y as u8, 0, 255]));
        let crop = Crop {
            left: 0.5,
            rotation: 0.0,
            ..Crop::default()
        };
        let trimmed = crop.render(source.clone()).unwrap();
        assert_eq!(trimmed.dimensions(), (3, 4));
        assert_eq!(trimmed.get_pixel(0, 0), source.get_pixel(3, 0));
        let rotated = Crop {
            rotation: 90.0,
            ..Crop::default()
        }
        .render(source.clone())
        .unwrap();
        assert_eq!(rotated.dimensions(), (4, 6));
        assert_eq!(rotated.get_pixel(3, 0), source.get_pixel(0, 0));
        let diagonal = Crop {
            rotation: 45.0,
            ..Crop::default()
        }
        .render(source)
        .unwrap();
        assert_eq!(diagonal.get_pixel(0, 0).0, [0; 4]);
    }
}
