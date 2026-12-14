use std::{io, sync::OnceLock};

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{AssetFormat, AssetRef, Change, Content, Error, Node, Result};

pub(crate) const TYPE_ID: &str = "forge.reference-monitor";
pub(crate) const PORT: &str = "image";
const NAME: &str = "Forge Reference Chart.png";
const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;

// The wedge and ramp are uniform in encoded signal. The dedicated gray patch is
// defined separately in linear light and encoded with the sRGB transfer function.
fn encode_level(value: f64) -> u16 {
    (value * f64::from(u16::MAX)).round() as u16
}

fn middle_gray() -> u16 {
    encode_level(1.055 * 0.18_f64.powf(1.0 / 2.4) - 0.055)
}

fn encode_chart() -> std::result::Result<Vec<u8>, png::EncodingError> {
    let max = u16::MAX;
    let gray = middle_gray();
    let colors = [
        [max, 0, 0],
        [0, max, 0],
        [0, 0, max],
        [0, max, max],
        [max, 0, max],
        [max, max, 0],
    ];
    let neutrals = [0, gray, max];
    let row = |sample: &dyn Fn(u32) -> [u16; 3]| {
        (0..WIDTH)
            .flat_map(|x| sample(x).into_iter().flat_map(u16::to_be_bytes))
            .collect::<Vec<u8>>()
    };
    let top = row(&|x| colors[(x * 3 / WIDTH) as usize]);
    let second = row(&|x| colors[3 + (x * 3 / WIDTH) as usize]);
    let wedge = row(&|x| [encode_level(f64::from(x * 11 / WIDTH) / 10.0); 3]);
    let ramp = row(&|x| [encode_level(f64::from(x) / f64::from(WIDTH - 1)); 3]);
    let patches = row(&|x| [neutrals[(x * 3 / WIDTH) as usize]; 3]);
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, WIDTH, HEIGHT);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Sixteen);
    encoder.set_source_srgb(png::SrgbRenderingIntent::RelativeColorimetric);
    {
        let mut writer = encoder.write_header()?;
        let mut raster = Vec::with_capacity((WIDTH * HEIGHT * 6) as usize);
        for y in 0..HEIGHT {
            raster.extend_from_slice(match y {
                0..270 => &top,
                270..540 => &second,
                540..720 => &wedge,
                720..900 => &ramp,
                _ => &patches,
            });
        }
        writer.write_image_data(&raster)?;
    }
    Ok(bytes)
}

fn identity(sha256: &str) -> Uuid {
    let hash = Sha256::digest(format!("{TYPE_ID}/1/{sha256}"));
    let mut id = [0; 16];
    id.copy_from_slice(&hash[..16]);
    id[6] = (id[6] & 0x0f) | 0x80;
    id[8] = (id[8] & 0x3f) | 0x80;
    Uuid::from_bytes(id)
}

pub(crate) fn chart() -> Result<(AssetRef, &'static [u8])> {
    static IMAGE: OnceLock<std::result::Result<Vec<u8>, png::EncodingError>> = OnceLock::new();
    let bytes = IMAGE
        .get_or_init(encode_chart)
        .as_deref()
        .map_err(|_| Error::Io(io::Error::other("Could not encode the reference chart")))?;
    let sha256 = format!("{:x}", Sha256::digest(bytes));
    let id = identity(&sha256);
    Ok((
        AssetRef {
            asset_id: id,
            version_id: id,
            format: AssetFormat::Png,
            name: NAME.into(),
            bytes: bytes.len() as u64,
            sha256,
        },
        bytes,
    ))
}

pub(crate) fn is_asset(asset: &AssetRef) -> bool {
    asset.format == AssetFormat::Png
        && asset.name == NAME
        && asset.asset_id == asset.version_id
        && asset.version_id == identity(&asset.sha256)
}

pub(crate) fn is_monitor(content: &Content) -> bool {
    matches!(content, Content::Portal { type_id, schema_version: 1, .. } if type_id == TYPE_ID)
}

pub(crate) fn asset(content: &Content) -> Result<Option<AssetRef>> {
    let Content::Portal {
        type_id,
        schema_version: 1,
        payload,
        ..
    } = content
    else {
        return Ok(None);
    };
    if type_id != TYPE_ID {
        return Ok(None);
    }
    let asset: AssetRef = serde_json::from_str(payload)?;
    asset.validate()?;
    if !is_asset(&asset) {
        return Err(Error::Invalid("Invalid Reference Monitor image"));
    }
    Ok(Some(asset))
}

pub(crate) fn output(content: &Content, port: &str) -> bool {
    port == PORT && is_monitor(content)
}

fn added_nodes(change: &Change) -> &[Node] {
    match change {
        Change::Add { node } | Change::AddConnected { node, .. } => std::slice::from_ref(node),
        Change::Paste { nodes, .. } => nodes,
        _ => &[],
    }
}

pub(crate) fn needs_chart(change: &Change) -> bool {
    added_nodes(change)
        .iter()
        .any(|node| is_monitor(&node.content))
}

pub(crate) fn attach(change: &mut Change, asset: &AssetRef) -> Result<()> {
    let nodes = match change {
        Change::Add { node } | Change::AddConnected { node, .. } => std::slice::from_mut(node),
        Change::Paste { nodes, .. } => nodes,
        _ => return Ok(()),
    };
    for node in nodes {
        if is_monitor(&node.content)
            && let Content::Portal { payload, .. } = &mut node.content
        {
            *payload = serde_json::to_string(asset)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chart_has_exact_patches_and_a_monotonic_sixteen_bit_signal() {
        let (asset, bytes) = chart().unwrap();
        assert!(is_asset(&asset));
        let reader = png::Decoder::new(io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        assert_eq!(
            reader.info().srgb,
            Some(png::SrgbRenderingIntent::RelativeColorimetric)
        );
        assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
        let image = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
            .unwrap()
            .into_rgb16();
        let m = u16::MAX;
        assert_eq!(image.dimensions(), (WIDTH, HEIGHT));
        assert_eq!(image.get_pixel(320, 135).0, [m, 0, 0]);
        assert_eq!(image.get_pixel(960, 135).0, [0, m, 0]);
        assert_eq!(image.get_pixel(1600, 135).0, [0, 0, m]);
        assert_eq!(image.get_pixel(320, 405).0, [0, m, m]);
        assert_eq!(image.get_pixel(960, 405).0, [m, 0, m]);
        assert_eq!(image.get_pixel(1600, 405).0, [m, m, 0]);
        assert_eq!(image.get_pixel(320, 990).0, [0; 3]);
        assert_eq!(image.get_pixel(960, 990).0, [30235; 3]);
        assert_eq!(image.get_pixel(1600, 990).0, [m; 3]);
        let decoded = (f64::from(middle_gray()) / 65535.0 + 0.055) / 1.055;
        assert!((decoded.powf(2.4) - 0.18).abs() < 0.00001);
        let wedge: std::collections::BTreeSet<_> =
            (0..WIDTH).map(|x| image.get_pixel(x, 630).0[0]).collect();
        assert_eq!(wedge.len(), 11);
        assert_eq!(image.get_pixel(0, 810).0, [0; 3]);
        assert_eq!(image.get_pixel(WIDTH - 1, 810).0, [m; 3]);
        assert!(
            (1..WIDTH).all(|x| image.get_pixel(x - 1, 810).0[0] < image.get_pixel(x, 810).0[0])
        );
    }
}
