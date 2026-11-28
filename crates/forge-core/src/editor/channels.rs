use image::{Rgba32FImage, RgbaImage};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Channels([bool; 4]);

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
