use image::Rgba32FImage;
use serde::{Deserialize, Serialize};

use super::channels::{
    BT601, BT709, YCBCR_BLUE_SCALE, YCBCR_RED_SCALE, YUV_BLUE_SCALE, YUV_RED_SCALE,
};
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InverseMatrix {
    Ycbcr709,
    Yuv601,
}

impl InverseMatrix {
    fn coefficients(self) -> [[f32; 2]; 3] {
        let ([kr, kg, kb], blue, red) = match self {
            Self::Ycbcr709 => (BT709, YCBCR_BLUE_SCALE, YCBCR_RED_SCALE),
            Self::Yuv601 => (BT601, YUV_BLUE_SCALE, YUV_RED_SCALE),
        };
        // Convert normalized chroma to RGB offsets from the encoding's luma.
        let mut offsets = [[0., red], [-kb * blue / kg, -kr * red / kg], [blue, 0.]];
        // The Y′ input is BT.709. Remove any BT.709 luma introduced by the offsets.
        for chroma in 0..2 {
            let luma_offset = BT709[0] * offsets[0][chroma]
                + BT709[1] * offsets[1][chroma]
                + BT709[2] * offsets[2][chroma];
            for component in &mut offsets {
                component[chroma] -= luma_offset;
            }
        }
        offsets
    }

    pub(crate) fn render(
        self,
        mut luma: Rgba32FImage,
        blue: &Rgba32FImage,
        red: &Rgba32FImage,
        alpha: Option<&Rgba32FImage>,
    ) -> Result<Rgba32FImage> {
        let dimensions = luma.dimensions();
        if blue.dimensions() != dimensions
            || red.dimensions() != dimensions
            || alpha.is_some_and(|mask| mask.dimensions() != dimensions)
        {
            return Err(Error::Invalid(
                "Inverse Matrix inputs must have the same dimensions",
            ));
        }
        let matrix = self.coefficients();
        for (x, y, pixel) in luma.enumerate_pixels_mut() {
            let light = pixel[0];
            let blue = blue.get_pixel(x, y)[2] - 0.5;
            let red = red.get_pixel(x, y)[0] - 0.5;
            let [r, g, b] = matrix.map(|[cb, cr]| light + cb * blue + cr * red);
            let alpha = alpha.map_or(1., |mask| mask.get_pixel(x, y)[0]);
            pixel.0 = [r, g, b, alpha];
        }
        Ok(luma)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::editor::{ChromaRepresentation, ColorChannel};
    use image::Rgba;

    #[test]
    fn both_inverse_matrices_round_trip_split_channels_in_each_chroma_representation() {
        let input = Rgba32FImage::from_fn(32, 32, |x, y| {
            Rgba([
                x as f32 / 17. - 0.2,
                y as f32 / 29.,
                (x ^ y) as f32 / 31.,
                ((x + y) % 32) as f32 / 31.,
            ])
        });
        for (operation, blue, red) in [
            (InverseMatrix::Ycbcr709, ColorChannel::Cb, ColorChannel::Cr),
            (InverseMatrix::Yuv601, ColorChannel::U, ColorChannel::V),
        ] {
            for representation in [
                ChromaRepresentation::ConstantLuma,
                ChromaRepresentation::Complementary,
            ] {
                let split =
                    |channel: ColorChannel| channel.render_encoded(input.clone(), representation);
                let luma = split(ColorChannel::Y);
                let blue = split(blue);
                let red = split(red);
                let alpha = split(ColorChannel::A);
                let output = operation
                    .render(luma.clone(), &blue, &red, Some(&alpha))
                    .unwrap();
                for (actual, expected) in output.pixels().zip(input.pixels()) {
                    for (actual, expected) in actual.0.into_iter().zip(expected.0) {
                        assert!((actual - expected).abs() < 1e-6);
                    }
                }
                let opaque = operation.render(luma, &blue, &red, None).unwrap();
                assert!(opaque.pixels().all(|pixel| pixel[3] == 1.));
            }
        }
    }
}
