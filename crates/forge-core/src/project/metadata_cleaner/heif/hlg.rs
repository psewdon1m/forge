use super::{Result, unsupported};

const REFERENCE_SDR_NITS: f32 = 100.0;
const REFERENCE_HLG_NITS: f32 = 1000.0;
const OOTF_EXPONENT: f32 = 0.2;
const PEAK: f32 = REFERENCE_HLG_NITS / REFERENCE_SDR_NITS;
const KNEE: f32 = 0.3;

fn scene_linear(value: u16) -> f32 {
    let signal = f32::from(value) / f32::from(u16::MAX);
    if signal <= 0.5 {
        signal * signal / 3.0
    } else {
        (((signal - 0.559_910_7) / 0.178_832_77).exp() + 0.284_668_92) / 12.0
    }
}

fn srgb_byte(value: f32) -> u8 {
    let value = value.clamp(0.0, 1.0);
    let encoded = if value <= 0.003_130_8 {
        12.92 * value
    } else {
        1.055 * value.powf(1.0 / 2.4) - 0.055
    };
    (255.0 * encoded).round() as u8
}

fn output_rgb(r: f32, g: f32, b: f32) -> [u8; 3] {
    // BT.2100 uses one gain derived from scene luminance for all three channels.
    let scene_luminance = 0.2627 * r + 0.6780 * g + 0.0593 * b;
    let gain = PEAK * scene_luminance.powf(OOTF_EXPONENT);
    // Linear Rec.2020 to Rec.709, with the D65 white point retained.
    let red = (1.660_491 * r - 0.587_641 * g - 0.072_850 * b) * gain;
    let green = (-0.124_550 * r + 1.132_9 * g - 0.008_350 * b) * gain;
    let blue = (-0.018_151 * r - 0.100_579 * g + 1.118_73 * b) * gain;
    let level = red.max(green).max(blue);
    let scale = if level <= KNEE {
        1.0
    } else {
        const A: f32 = -KNEE * KNEE * (PEAK - 1.0) / (KNEE * KNEE - 2.0 * KNEE + PEAK);
        const B: f32 = (KNEE * KNEE - 2.0 * KNEE * PEAK + PEAK) / (PEAK - 1.0);
        const FACTOR: f32 = (B + KNEE) * (B + KNEE) / (B - A);
        FACTOR * (level + A) / ((level + B) * level)
    };
    [
        srgb_byte(red * scale),
        srgb_byte(green * scale),
        srgb_byte(blue * scale),
    ]
}

pub(super) fn rgb8(signal: &[u8], observe: &mut impl FnMut() -> Result<()>) -> Result<Vec<u8>> {
    if !signal.len().is_multiple_of(6) {
        return Err(unsupported());
    }
    let plane_size = signal.len() / 3;
    let (greens, other) = signal.split_at(plane_size);
    let (blues, reds) = other.split_at(plane_size);
    let lookup: Vec<_> = (0..=u16::MAX).map(scene_linear).collect();
    let linear = |pair: [u8; 2]| lookup[usize::from(u16::from_le_bytes(pair))];
    let channels = reds
        .as_chunks::<2>()
        .0
        .iter()
        .zip(greens.as_chunks::<2>().0)
        .zip(blues.as_chunks::<2>().0);
    let mut rgb = Vec::with_capacity(signal.len() / 2);
    for (index, ((red, green), blue)) in channels.enumerate() {
        if index.is_multiple_of(4096) {
            observe()?;
        }
        rgb.extend_from_slice(&output_rgb(linear(*red), linear(*green), linear(*blue)));
    }
    Ok(rgb)
}
