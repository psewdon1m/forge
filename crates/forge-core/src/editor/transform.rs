use image::{ImageBuffer, Pixel, Primitive, Rgba, Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Units {
    Relative,
    Pixels,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Transform {
    pub units: Units,
    pub center: [f64; 2],
    pub pivot: [f64; 2],
    pub size_aspect: bool,
    pub size: f64,
    pub aspect: f64,
    pub angle: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}

pub(crate) struct TransformMapping {
    pub adjustment: [f64; 2],
    pub pivot: [f64; 2],
    pub scale: [f64; 2],
    pub sin: f64,
    pub cos: f64,
}

impl Transform {
    pub(crate) fn preview(mut self, scale: f64) -> Self {
        if self.units == Units::Pixels {
            self.center = self.center.map(|value| value * scale);
            self.pivot = self.pivot.map(|value| value * scale);
        }
        self
    }

    pub(crate) fn validate(self) -> Result<()> {
        let limit = match self.units {
            Units::Relative => 10_000.0,
            Units::Pixels => 100_000_000.0,
        };
        if self
            .center
            .into_iter()
            .chain(self.pivot)
            .any(|value| !(-limit..=limit).contains(&value))
            || !(0.001..=1_000.0).contains(&self.size)
            || !(0.001..=1_000.0).contains(&self.aspect)
            || !(-36_000.0..=36_000.0).contains(&self.angle)
        {
            return Err(Error::Invalid(
                "Transform settings exceed the supported range",
            ));
        }
        Ok(())
    }

    pub(crate) fn render(self, input: RgbaImage) -> RgbaImage {
        self.render_samples(
            input,
            |bytes| bytes.map(f64::from),
            |values| {
                if values[3] < 0.5 {
                    [0; 4]
                } else {
                    values.map(|value| value.round() as u8)
                }
            },
        )
    }

    pub(crate) fn render_float(self, input: Rgba32FImage) -> Rgba32FImage {
        self.render_samples(
            input,
            |samples| samples.map(f64::from),
            |values| values.map(|value| value as f32),
        )
    }

    pub(crate) fn mapping(self, width: u32, height: u32) -> Option<TransformMapping> {
        let dims = [f64::from(width), f64::from(height)];
        let to_pixels = |[x, y]: [f64; 2]| match self.units {
            Units::Relative => [x * dims[0], y * dims[1]],
            Units::Pixels => [x, y],
        };
        let [cx, cy] = to_pixels(self.center);
        let [px, py] = to_pixels(self.pivot);
        let dx = cx - dims[0] / 2.0;
        let dy = cy - dims[1] / 2.0;
        let mut sx = if self.size_aspect {
            self.size * self.aspect.sqrt()
        } else {
            self.size
        };
        let mut sy = if self.size_aspect {
            self.size / self.aspect.sqrt()
        } else {
            self.aspect
        };
        if self.flip_x {
            sx = -sx;
        }
        if self.flip_y {
            sy = -sy;
        }
        let angle = self.angle.rem_euclid(360.0);
        if angle == 0.0 && dx == 0.0 && dy == 0.0 && sx == 1.0 && sy == 1.0 {
            return None;
        }
        let (sin, cos) = angle.to_radians().sin_cos();
        Some(TransformMapping {
            adjustment: [dx, dy],
            pivot: [px, py],
            scale: [sx, sy],
            sin,
            cos,
        })
    }

    fn render_samples<T: Primitive>(
        self,
        input: ImageBuffer<Rgba<T>, Vec<T>>,
        unpack: impl Fn([T; 4]) -> [f64; 4],
        pack: impl Fn([f64; 4]) -> [T; 4],
    ) -> ImageBuffer<Rgba<T>, Vec<T>>
    where
        Rgba<T>: Pixel<Subpixel = T>,
    {
        let (width, height) = input.dimensions();
        let Some(TransformMapping {
            adjustment: [dx, dy],
            pivot: [px, py],
            scale: [sx, sy],
            sin,
            cos,
        }) = self.mapping(width, height)
        else {
            return input;
        };
        ImageBuffer::from_fn(width, height, |x, y| {
            let x = f64::from(x) + 0.5 - px - dx;
            let y = f64::from(y) + 0.5 - py - dy;
            let u = (cos * x + sin * y) / sx + px - 0.5;
            let v = (-sin * x + cos * y) / sy + py - 0.5;
            Rgba(pack(sample(&input, u, v, &unpack)))
        })
    }
}

pub(super) fn sample<T: Primitive>(
    image: &ImageBuffer<Rgba<T>, Vec<T>>,
    x: f64,
    y: f64,
    unpack: impl Fn([T; 4]) -> [f64; 4],
) -> [f64; 4]
where
    Rgba<T>: Pixel<Subpixel = T>,
{
    if x < -1.0 || y < -1.0 || x >= f64::from(image.width()) || y >= f64::from(image.height()) {
        return [0.; 4];
    }
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - f64::from(ix);
    let fy = y - f64::from(iy);
    let mut sum = [0.0; 4];
    for (ix, iy, weight) in [
        (ix, iy, (1.0 - fx) * (1.0 - fy)),
        (ix + 1, iy, fx * (1.0 - fy)),
        (ix, iy + 1, (1.0 - fx) * fy),
        (ix + 1, iy + 1, fx * fy),
    ] {
        if weight <= 0.0 || ix < 0 || iy < 0 {
            continue;
        }
        let Some(pixel) = image.get_pixel_checked(ix as u32, iy as u32) else {
            continue;
        };
        let pixel = unpack(pixel.0);
        let alpha = pixel[3] * weight;
        for channel in 0..3 {
            sum[channel] += pixel[channel] * alpha;
        }
        sum[3] += alpha;
    }
    let alpha = sum[3];
    if alpha <= 0. {
        return [0.; 4];
    }
    [sum[0] / alpha, sum[1] / alpha, sum[2] / alpha, alpha]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn units_match_and_bilinear_edges_keep_alpha() {
        let mut input = RgbaImage::new(4, 2);
        input.put_pixel(0, 0, Rgba([200, 30, 10, 255]));
        input.put_pixel(1, 0, Rgba([0, 0, 255, 0]));
        let transform = Transform {
            units: Units::Pixels,
            center: [2.5, 1.0],
            pivot: [2.0, 1.0],
            size_aspect: true,
            size: 1.0,
            aspect: 1.0,
            angle: 0.0,
            flip_x: false,
            flip_y: false,
        };
        let translated = transform.render(input.clone());
        assert_eq!(translated.get_pixel(0, 0).0, [200, 30, 10, 128]);
        assert_eq!(translated.get_pixel(1, 0).0, [200, 30, 10, 128]);
        assert_eq!(translated.get_pixel(2, 0).0, [0; 4]);
        let relative = Transform {
            units: Units::Relative,
            center: [0.625, 0.5],
            pivot: [0.5; 2],
            ..transform
        };
        assert_eq!(relative.render(input.clone()), translated);
        let flipped = Transform {
            center: [2.0, 1.0],
            flip_x: true,
            ..transform
        };
        assert_eq!(
            flipped.render(input.clone()).get_pixel(3, 0).0,
            [200, 30, 10, 255]
        );
        let rotated = Transform {
            center: [2.0, 1.0],
            pivot: [1.0, 1.0],
            angle: 90.0,
            ..transform
        };
        assert_eq!(rotated.render(input).get_pixel(1, 0).0, [200, 30, 10, 255]);
    }
}
