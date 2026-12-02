use std::io::Cursor;

use image::{
    DynamicImage, ImageDecoder, ImageEncoder,
    codecs::{jpeg::JpegEncoder, png::PngEncoder, webp::WebPEncoder},
};

use super::{
    AssetFormat, Cleaned, CleanerMode, Error, Removed, Result, Scratch, camera, malformed, note,
};
use crate::local_tool::executable;

pub(super) fn unavailable() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "The stored crop could not be applied safely. Export the visible crop as a raster image first.",
    )
}

pub(super) fn recipe(tags: &camera::Tags) -> Result<Option<[f64; 4]>> {
    let tag = |name: &str| {
        tags.iter()
            .find(|(key, _)| {
                key.split(':').any(|group| group == "XMP-crs")
                    && key.rsplit(':').next() == Some(name)
            })
            .map(|(_, value)| value)
    };
    let number =
        |name| tag(name).and_then(|value| value.as_f64().or_else(|| value.as_str()?.parse().ok()));
    if tag("HasCrop").is_some_and(|value| {
        value.as_bool() == Some(false)
            || value.as_f64() == Some(0.0)
            || value
                .as_str()
                .is_some_and(|value| value.eq_ignore_ascii_case("false"))
    }) {
        return Ok(None);
    }
    let bounds = ["CropLeft", "CropTop", "CropRight", "CropBottom"].map(number);
    if bounds.iter().all(Option::is_none) && tag("HasCrop").is_none() {
        return Ok(None);
    }
    let [Some(left), Some(top), Some(right), Some(bottom)] = bounds else {
        return Err(unavailable());
    };
    if ![left, top, right, bottom]
        .into_iter()
        .all(|value| (0.0..=1.0).contains(&value))
        || left >= right
        || top >= bottom
        || number("CropAngle").is_some_and(|angle| angle.abs() > 0.001)
    {
        return Err(unavailable());
    }
    Ok(([left, top, right, bottom] != [0.0, 0.0, 1.0, 1.0]).then_some([left, top, right, bottom]))
}

pub(super) fn apply(
    format: AssetFormat,
    name: &str,
    bytes: &[u8],
    mode: CleanerMode,
) -> Result<Option<Cleaned>> {
    if ![
        b"http://ns.adobe.com/".as_slice(),
        b"XML:com.adobe.xmp",
        b"XMP ",
    ]
    .into_iter()
    .any(|marker| bytes.windows(marker.len()).any(|part| part == marker))
    {
        return Ok(None);
    }
    let program = executable("FORGE_METADATA_EXIFTOOL", "exiftool").ok_or_else(unavailable)?;
    let scratch = Scratch::new(name, bytes)?;
    let input = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(malformed)?;
    let tags = camera::inspect(&program, &scratch, input, CleanerMode::Balance)?;
    let Some([left, top, right, bottom]) = recipe(&tags)? else {
        return Ok(None);
    };
    if bytes.windows(4).any(|part| match format {
        AssetFormat::Png => part == b"acTL",
        AssetFormat::Webp => part == b"ANIM",
        _ => false,
    }) {
        return Err(unavailable());
    }
    let mut decoder = crate::assets::image_reader(Cursor::new(bytes), format)?
        .into_decoder()
        .map_err(|_| malformed())?;
    let orientation = decoder.orientation().map_err(|_| malformed())?;
    let profile = if mode.full() {
        None
    } else {
        decoder.icc_profile().map_err(|_| malformed())?
    };
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| malformed())?;
    image.apply_orientation(orientation);
    let x = (left * f64::from(image.width())).ceil() as u32;
    let y = (top * f64::from(image.height())).ceil() as u32;
    let right = (right * f64::from(image.width())).floor() as u32;
    let bottom = (bottom * f64::from(image.height())).floor() as u32;
    if right <= x || bottom <= y {
        return Err(unavailable());
    }
    let visible = image.crop_imm(x, y, right - x, bottom - y);
    let mut output = Vec::new();
    match format {
        AssetFormat::Jpeg => encode(
            JpegEncoder::new_with_quality(&mut output, 95),
            &visible.into_rgb8().into(),
            profile,
        )?,
        AssetFormat::Png => encode(PngEncoder::new(&mut output), &visible, profile)?,
        AssetFormat::Webp => encode(WebPEncoder::new_lossless(&mut output), &visible, profile)?,
        _ => return Err(unavailable()),
    }
    let mut removed = Removed::new();
    note(&mut removed, "Pixels outside the stored crop");
    note(&mut removed, "EXIF, GPS, XMP and auxiliary images");
    Ok(Some((output, removed)))
}

fn encode(
    mut encoder: impl ImageEncoder,
    image: &DynamicImage,
    profile: Option<Vec<u8>>,
) -> Result<()> {
    if let Some(profile) = profile {
        encoder.set_icc_profile(profile).map_err(|_| malformed())?;
    }
    encoder
        .write_image(
            image.as_bytes(),
            image.width(),
            image.height(),
            image.color().into(),
        )
        .map_err(|_| malformed())
}
