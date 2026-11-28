use image::RgbaImage;
use serde::{Deserialize, Serialize};
use tiny_skia::{FillRule, Mask, PathBuilder, Rect, Transform};

use crate::{Error, Result};

use super::{Frame, blur::feather_mask};

const MIN_POINTS: usize = 3;
const MAX_POINTS: usize = 64;

type Point = [f32; 2];

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Geometry {
    Rectangle {
        center: Point,
        size: Point,
        rotation: f32,
    },
    Ellipse {
        center: Point,
        size: Point,
        rotation: f32,
    },
    Polygon {
        points: Vec<Point>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShapeMask {
    geometry: Geometry,
    feather: f32,
    opacity: f32,
    invert: bool,
}

impl ShapeMask {
    pub(crate) fn preview(&self, scale: f64) -> Self {
        Self {
            feather: self.feather * scale as f32,
            ..self.clone()
        }
    }

    pub(crate) fn validate(&self) -> Result<()> {
        let valid_position = |point: &Point| point.iter().all(|x| (-2. ..=3.).contains(x));
        let valid = match &self.geometry {
            Geometry::Rectangle {
                center,
                size,
                rotation,
            }
            | Geometry::Ellipse {
                center,
                size,
                rotation,
            } => {
                valid_position(center)
                    && size.iter().all(|x| (0.001..=2.).contains(x))
                    && (-180. ..=180.).contains(rotation)
            }
            Geometry::Polygon { points } => {
                (MIN_POINTS..=MAX_POINTS).contains(&points.len())
                    && points.iter().all(valid_position)
            }
        } && (0. ..=256.).contains(&self.feather)
            && (0. ..=1.).contains(&self.opacity);
        if valid {
            Ok(())
        } else {
            Err(Error::Invalid(
                "Mask shape settings exceed the supported range",
            ))
        }
    }

    pub(crate) fn name(&self) -> &'static str {
        match &self.geometry {
            Geometry::Rectangle { .. } => "Rectangle.png",
            Geometry::Ellipse { .. } => "Ellipse.png",
            Geometry::Polygon { .. } => "Polygon.png",
        }
    }

    pub(crate) fn pixels(&self, frame: Frame) -> Result<RgbaImage> {
        frame.validate()?;
        self.validate()?;
        if self.opacity == 0. {
            return Ok(RgbaImage::new(frame.width, frame.height));
        }
        let mut mask = Mask::new(frame.width, frame.height).ok_or(Error::Limit)?;
        let to_pixels = |[x, y]: Point| [x * frame.width as f32, y * frame.height as f32];
        let (path, transform) = match &self.geometry {
            Geometry::Rectangle {
                center,
                size,
                rotation,
            }
            | Geometry::Ellipse {
                center,
                size,
                rotation,
            } => {
                let [x, y] = to_pixels(*center);
                let [w, h] = to_pixels(*size);
                let rect = Rect::from_xywh(x - w * 0.5, y - h * 0.5, w, h).ok_or(Error::Limit)?;
                let path = if matches!(self.geometry, Geometry::Rectangle { .. }) {
                    Some(PathBuilder::from_rect(rect))
                } else {
                    PathBuilder::from_oval(rect)
                };
                (path, Transform::from_rotate_at(*rotation, x, y))
            }
            Geometry::Polygon { points } => {
                let [x, y] = to_pixels(points[0]);
                let mut path = PathBuilder::new();
                path.move_to(x, y);
                for &point in &points[1..] {
                    let [x, y] = to_pixels(point);
                    path.line_to(x, y);
                }
                path.close();
                (path.finish(), Transform::identity())
            }
        };
        if let Some(path) = path {
            mask.fill_path(&path, FillRule::EvenOdd, true, transform);
            feather_mask(
                mask.data_mut(),
                frame.width as usize,
                frame.height as usize,
                self.feather,
            );
        }
        let rgba = mask
            .data()
            .iter()
            .flat_map(|&alpha| {
                let coverage = if self.invert { 255 - alpha } else { alpha };
                let alpha = (f32::from(coverage) * self.opacity).round() as u8;
                let white = if alpha > 0 { 255 } else { 0 };
                [white, white, white, alpha]
            })
            .collect();
        RgbaImage::from_raw(frame.width, frame.height, rgba).ok_or(Error::Limit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::merge::{BlendMode, Merge, Operator};
    use image::Rgba;

    #[test]
    fn shapes_rasterize_to_alpha_and_mask_merge() {
        let frame = Frame {
            width: 40,
            height: 20,
        };
        let mut mask = ShapeMask {
            geometry: Geometry::Rectangle {
                center: [0.5, 0.5],
                size: [0.6, 0.5],
                rotation: 0.,
            },
            feather: 0.,
            opacity: 1.,
            invert: false,
        };
        let rectangle = mask.pixels(frame).unwrap();
        assert_eq!(rectangle.get_pixel(9, 6).0, [255; 4]);
        assert_eq!(rectangle.get_pixel(0, 0).0, [0; 4]);
        mask.geometry = Geometry::Ellipse {
            center: [0.5, 0.5],
            size: [0.6, 0.5],
            rotation: 0.,
        };
        let ellipse = mask.pixels(frame).unwrap();
        assert_eq!(ellipse.get_pixel(20, 10).0, [255; 4]);
        assert_eq!(ellipse.get_pixel(9, 6).0, [0; 4]);
        assert!(ellipse.pixels().any(|pixel| (1..255).contains(&pixel[3])));
        mask.geometry = Geometry::Polygon {
            points: vec![[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]],
        };
        let polygon = mask.pixels(frame).unwrap();
        assert_eq!(polygon.get_pixel(20, 6).0, [255; 4]);
        assert_eq!(polygon.get_pixel(2, 16).0, [0; 4]);

        let background = RgbaImage::from_pixel(frame.width, frame.height, Rgba([12, 13, 14, 255]));
        let foreground = RgbaImage::from_pixel(frame.width, frame.height, Rgba([91, 92, 93, 255]));
        let merge = Merge {
            mode: BlendMode::Normal,
            operator: Operator::Over,
            additive: 0.,
            alpha_gain: 1.,
            burn_in: 0.,
            blend: 1.,
        };
        let merged = merge.render(&background, &foreground, Some(&polygon));
        assert_eq!(merged.get_pixel(20, 6).0, [91, 92, 93, 255]);
        assert_eq!(merged.get_pixel(2, 16).0, [12, 13, 14, 255]);

        mask.invert = true;
        mask.opacity = 0.5;
        let inverted = mask.pixels(frame).unwrap();
        assert_eq!(inverted.get_pixel(20, 6)[3], 0);
        assert_eq!(inverted.get_pixel(2, 16)[3], 128);
        mask.invert = false;
        mask.opacity = 1.;
        mask.feather = 4.;
        assert!((1..255).contains(&mask.pixels(frame).unwrap().get_pixel(20, 18)[3]));
    }
}
