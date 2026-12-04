use image::{Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Channels([bool; 4]);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorChannel {
    R,
    G,
    B,
    Y,
    Cb,
    Cr,
    U,
    V,
    A,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChromaRepresentation {
    #[default]
    ConstantLuma,
    Complementary,
}

pub(super) const BT709: [f32; 3] = [0.2126, 0.7152, 0.0722];
pub(super) const BT601: [f32; 3] = [0.299, 0.587, 0.114];
pub(super) const YCBCR_RED_SCALE: f32 = 1.5748;
pub(super) const YCBCR_BLUE_SCALE: f32 = 1.8556;
pub(super) const YUV_RED_SCALE: f32 = 1.402;
pub(super) const YUV_BLUE_SCALE: f32 = 1.772;

fn luma([r, g, b]: [f32; 3], [kr, kg, kb]: [f32; 3]) -> f32 {
    kr * r + kg * g + kb * b
}

pub(super) fn rgb_to_yuv([r, g, b]: [f32; 3]) -> [f32; 3] {
    // Full-range BT.601 coefficients on encoded RGB, with neutral chroma at 0.5.
    let y = luma([r, g, b], BT601);
    [
        y,
        0.5 + (b - y) / YUV_BLUE_SCALE,
        0.5 + (r - y) / YUV_RED_SCALE,
    ]
}

impl ColorChannel {
    pub(crate) fn is_chroma(self) -> bool {
        matches!(self, Self::Cb | Self::Cr | Self::U | Self::V)
    }

    pub(crate) fn render_encoded(
        self,
        mut image: Rgba32FImage,
        representation: ChromaRepresentation,
    ) -> Rgba32FImage {
        for pixel in image.pixels_mut() {
            let [r, g, b, a] = pixel.0;
            let rgb = [r, g, b];
            let [red, green, blue] = match self {
                Self::R => [r, 0., 0.],
                Self::G => [0., g, 0.],
                Self::B => [0., 0., b],
                Self::Y => [luma(rgb, BT709); 3],
                Self::A => [a; 3],
                Self::Cb => representation.blue((b - luma(rgb, BT709)) / YCBCR_BLUE_SCALE, BT709),
                Self::Cr => representation.red((r - luma(rgb, BT709)) / YCBCR_RED_SCALE, BT709),
                // Normalizing classical U/V to ±0.5 cancels their individual scale factors.
                Self::U => representation.blue((b - luma(rgb, BT601)) / YUV_BLUE_SCALE, BT601),
                Self::V => representation.red((r - luma(rgb, BT601)) / YUV_RED_SCALE, BT601),
            };
            pixel.0 = [red, green, blue, 1.];
        }
        image
    }
}

impl ChromaRepresentation {
    fn blue(self, difference: f32, [_, kg, kb]: [f32; 3]) -> [f32; 3] {
        match self {
            Self::ConstantLuma => [0.5, 0.5 - (kb / kg) * difference, 0.5 + difference],
            Self::Complementary => [0.5 - difference, 0.5 - difference, 0.5 + difference],
        }
    }

    fn red(self, difference: f32, [kr, kg, _]: [f32; 3]) -> [f32; 3] {
        match self {
            Self::ConstantLuma => [0.5 + difference, 0.5 - (kr / kg) * difference, 0.5],
            Self::Complementary => [0.5 + difference, 0.5 - difference, 0.5 - difference],
        }
    }
}

impl Channels {
    pub(crate) fn render_float(self, mut image: Rgba32FImage) -> Rgba32FImage {
        let keeps_color = self.0[..3].contains(&true);
        for pixel in image.pixels_mut() {
            let alpha = pixel[3];
            if keeps_color {
                for channel in 0..3 {
                    if !self.0[channel] {
                        pixel[channel] = 0.;
                    }
                }
                if !self.0[3] {
                    pixel[3] = 1.;
                }
            } else if self.0[3] && alpha > 0. {
                pixel.0 = [1., 1., 1., alpha];
            } else {
                pixel.0 = [0.; 4];
            }
        }
        image
    }

    pub(crate) fn is_identity(self) -> bool {
        self.0 == [true; 4]
    }

    pub(crate) fn render(self, mut image: RgbaImage) -> RgbaImage {
        let keeps_color = self.0[..3].contains(&true);
        for pixel in image.pixels_mut() {
            let [r, g, b, alpha] = pixel.0;
            pixel.0 = if keeps_color {
                [
                    if self.0[0] { r } else { 0 },
                    if self.0[1] { g } else { 0 },
                    if self.0[2] { b } else { 0 },
                    if self.0[3] { alpha } else { 255 },
                ]
            } else if self.0[3] && alpha != 0 {
                // White also gives full luminance when Merge receives an entirely opaque mask.
                [255, 255, 255, alpha]
            } else {
                [0; 4]
            };
        }
        image
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn component_images_keep_straight_rgb_and_put_coverage_in_an_opaque_gray_mask() {
        let input = Rgba32FImage::from_pixel(3, 2, Rgba([0.8, 0.6, 0.4, 0.02]));
        for (channel, expected) in [
            (ColorChannel::R, [0.8, 0., 0., 1.]),
            (ColorChannel::G, [0., 0.6, 0., 1.]),
            (ColorChannel::B, [0., 0., 0.4, 1.]),
            (ColorChannel::Y, [0.62808, 0.62808, 0.62808, 1.]),
            (ColorChannel::A, [0.02, 0.02, 0.02, 1.]),
        ] {
            let output = channel.render_encoded(input.clone(), ChromaRepresentation::default());
            assert_eq!(output.dimensions(), input.dimensions());
            assert!(output.pixels().all(|pixel| {
                pixel
                    .0
                    .into_iter()
                    .zip(expected)
                    .all(|(actual, wanted)| (actual - wanted).abs() < 1e-6)
            }));
        }
    }

    #[test]
    fn chroma_preserves_the_sign_and_neutral_point_in_both_representations() {
        let input = Rgba32FImage::from_raw(
            4,
            1,
            vec![
                1., 0., 0., 0., 0., 0., 1., 0.4, 0.3, 0.3, 0.3, 1., 2., 0., 0., 1.,
            ],
        )
        .unwrap();
        for (channel, coefficients, axis, primary) in [
            (ColorChannel::Cr, BT709, 0, 0),
            (ColorChannel::Cb, BT709, 2, 1),
            (ColorChannel::V, BT601, 0, 0),
            (ColorChannel::U, BT601, 2, 1),
        ] {
            let constant =
                channel.render_encoded(input.clone(), ChromaRepresentation::ConstantLuma);
            let complementary =
                channel.render_encoded(input.clone(), ChromaRepresentation::Complementary);
            assert_eq!(constant.get_pixel(primary, 0)[axis], 1.);
            assert!(constant.get_pixel(1 - primary, 0)[axis] < 0.5);
            for (strict, bright) in constant.pixels().zip(complementary.pixels()) {
                assert!((luma([strict[0], strict[1], strict[2]], coefficients) - 0.5).abs() < 1e-6);
                assert_eq!(strict[axis], bright[axis]);
                assert_eq!(strict[3], 1.);
                assert_eq!(bright[3], 1.);
                assert!((bright[(axis + 1) % 3] - (1. - bright[axis])).abs() < 1e-6);
            }
            for pixel in [constant.get_pixel(2, 0), complementary.get_pixel(2, 0)] {
                assert!(pixel.0[..3].iter().all(|value| (value - 0.5).abs() < 1e-6));
            }
            if axis == 0 {
                assert!(constant.get_pixel(3, 0)[axis] > 1.);
            }
        }
    }

    #[test]
    fn channel_selection_keeps_components_and_alpha_mask_coverage() {
        let input = RgbaImage::from_pixel(3, 2, Rgba([24, 80, 175, 128]));
        for (enabled, expected) in [
            ([true, true, true, true], [24, 80, 175, 128]),
            ([true, false, true, false], [24, 0, 175, 255]),
            ([false, true, false, true], [0, 80, 0, 128]),
            ([false, false, false, true], [255, 255, 255, 128]),
            ([false; 4], [0; 4]),
        ] {
            let output = Channels(enabled).render(input.clone());
            assert_eq!(output.dimensions(), input.dimensions());
            assert!(output.pixels().all(|pixel| pixel.0 == expected));
        }
        let opaque = RgbaImage::from_pixel(1, 1, Rgba([0, 0, 0, 255]));
        assert_eq!(
            Channels([false, false, false, true])
                .render(opaque)
                .get_pixel(0, 0)
                .0,
            [255; 4]
        );
    }
}
