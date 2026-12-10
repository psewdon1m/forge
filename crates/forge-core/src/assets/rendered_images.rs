use std::{
    collections::BTreeMap,
    io::{BufRead, Cursor, Read},
};

use exr::{
    meta::{
        BlockDescription, MetaData,
        attribute::{AttributeValue, Chromaticities, SampleType},
        header::Header,
    },
    prelude::*,
};
use flashraw::{CorruptionPolicy, DecodeOptions, Demosaic, FlashRaw, OutputFormat, RawPixelData};
use image::{DynamicImage, Rgb, RgbImage, Rgba, Rgba32FImage, RgbaImage, metadata::Orientation};
use moxcms::{Chromaticity, ColorPrimaries, ColorProfile, Matrix3d, Vector3d, XyY};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{AssetFormat, Error, Result, decode_image};

const MAX_EXR_PIXELS: usize = 64_000_000;
const MAX_DIMENSION: usize = 16_384;
const MAX_RAW_PIXELS: u64 = 105_000_000;
const MAX_EXR_BLOCK_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXR_HEADER_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PRIVACY_EXR_PIXELS: usize = 16_000_000;
const SRGB_CHROMATICITIES: Chromaticities = Chromaticities {
    red: Vec2(0.64, 0.33),
    green: Vec2(0.30, 0.60),
    blue: Vec2(0.15, 0.06),
    white: Vec2(0.3127, 0.3290),
};

struct ExrLayer {
    size: [u32; 2],
    channels: [String; 4],
    chromaticities: Option<Chromaticities>,
}

fn invalid_exr() -> Error {
    Error::Invalid("Choose a readable OpenEXR with a flat RGB or RGBA layer")
}

fn exr_layer(input: impl BufRead) -> Result<ExrLayer> {
    let metadata = MetaData::read_from_buffered(input.take(MAX_EXR_HEADER_BYTES), false)
        .map_err(|_| invalid_exr())?;
    let mut preferred = None;
    for header in metadata.headers.iter().filter(|header| !header.deep) {
        let Vec2(width, height) = header.layer_size;
        let Vec2(block_width, block_height) = match header.blocks {
            BlockDescription::ScanLines => Vec2(width, header.compression.scan_lines_per_block()),
            BlockDescription::Tiles(tiles) => tiles.tile_size,
        };
        let block_bytes = block_width
            .saturating_mul(block_height)
            .saturating_mul(header.channels.bytes_per_pixel);
        if width == 0
            || height == 0
            || width > MAX_DIMENSION
            || height > MAX_DIMENSION
            || width * height > MAX_EXR_PIXELS
            || block_bytes > MAX_EXR_BLOCK_BYTES
            || header.chunk_count > 1_000_000
        {
            return Err(Error::Limit);
        }
        let mut groups = BTreeMap::<String, u8>::new();
        for channel in header
            .channels
            .list
            .iter()
            .filter(|channel| channel.sampling == Vec2(1, 1))
        {
            let name = channel.name.to_string();
            let (prefix, component) = name.rsplit_once('.').unwrap_or(("", &name));
            let bit = match component {
                "R" => 1,
                "G" => 2,
                "B" => 4,
                _ => continue,
            };
            *groups.entry(prefix.to_owned()).or_default() |= bit;
        }
        for (prefix, _) in groups.into_iter().filter(|(_, bits)| *bits == 7) {
            let pass = prefix.rsplit('.').next().unwrap_or_default();
            let rank = if prefix.is_empty() {
                0
            } else if ["Combined", "Beauty", "RGBA", "RGB"]
                .iter()
                .any(|name| pass.eq_ignore_ascii_case(name))
            {
                1
            } else {
                2
            };
            if preferred
                .as_ref()
                .is_none_or(|(previous, _)| rank < *previous)
            {
                let channels = ["R", "G", "B", "A"].map(|channel| {
                    if prefix.is_empty() {
                        channel.to_owned()
                    } else {
                        format!("{prefix}.{channel}")
                    }
                });
                preferred = Some((
                    rank,
                    ExrLayer {
                        size: [width as u32, height as u32],
                        channels,
                        chromaticities: header.shared_attributes.chromaticities,
                    },
                ));
            }
        }
    }
    preferred.map(|(_, layer)| layer).ok_or_else(invalid_exr)
}

pub(super) fn exr_dimensions(input: impl BufRead) -> Result<[u32; 2]> {
    Ok(exr_layer(input)?.size)
}

fn srgb(value: f32) -> u8 {
    let linear = value.clamp(0.0, 1.0);
    let encoded = if linear <= 0.003_130_8 {
        linear * 12.92
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    };
    (encoded * 255.0).round() as u8
}

fn privacy_exr_has_rec709(header: &Header) -> bool {
    let attributes = &header.shared_attributes;
    let mut tagged = false;
    if let Some(color) = attributes.chromaticities {
        tagged = true;
        let chromaticities = [color.red, color.green, color.blue, color.white];
        let standard = SRGB_CHROMATICITIES;
        if chromaticities
            .into_iter()
            .zip([standard.red, standard.green, standard.blue, standard.white])
            .any(|(Vec2(x, y), Vec2(rx, ry))| {
                !x.is_finite() || !y.is_finite() || (x - rx).abs().max((y - ry).abs()) > 0.0001
            })
        {
            return false;
        }
    }
    for (name, value) in attributes.other.iter().chain(&header.own_attributes.other) {
        if name.eq("colorInteropID") {
            if !matches!(value, AttributeValue::Text(text) if text.eq("lin_rec709_scene") || text.eq("lin_rec709"))
            {
                return false;
            }
            tagged = true;
        }
    }
    tagged
}

struct PrivacyExrPixels {
    image: RgbImage,
    seen: Vec<u8>,
    written: usize,
    valid: bool,
}

impl PrivacyExrPixels {
    fn write(&mut self, Vec2(x, y): Vec2<usize>, channels: [f32; 3]) {
        if !self.valid {
            return;
        }
        let width = self.image.width() as usize;
        if x >= width
            || y >= self.image.height() as usize
            || channels.iter().any(|v| !v.is_finite())
        {
            self.valid = false;
            return;
        }
        let index = y * width + x;
        let bit = 1 << (index % 8);
        let seen = &mut self.seen[index / 8];
        if *seen & bit != 0 {
            self.valid = false;
            return;
        }
        *seen |= bit;
        self.written += 1;
        self.image
            .put_pixel(x as u32, y as u32, Rgb(channels.map(srgb)));
    }
}

pub(super) fn privacy_exr_display(bytes: &[u8]) -> Result<RgbImage> {
    let metadata = MetaData::read_from_buffered(bytes.take(MAX_EXR_HEADER_BYTES), true)
        .map_err(|_| invalid_exr())?;
    let [header] = metadata.headers.as_slice() else {
        return Err(invalid_exr());
    };
    let Vec2(width, height) = header.layer_size;
    if width > MAX_DIMENSION
        || height > MAX_DIMENSION
        || width.saturating_mul(height) > MAX_PRIVACY_EXR_PIXELS
    {
        return Err(Error::Limit);
    }
    let display = header.shared_attributes.display_window;
    let own = &header.own_attributes;
    if width == 0
        || height == 0
        || header.deep
        || metadata.requirements.has_deep_data
        || metadata.requirements.has_multiple_layers
        || !matches!(header.blocks, BlockDescription::ScanLines)
        || !matches!(
            header.compression,
            Compression::Uncompressed
                | Compression::RLE
                | Compression::ZIP1
                | Compression::ZIP16
                | Compression::PIZ
        )
        || header.chunk_count != height.div_ceil(header.compression.scan_lines_per_block())
        || display.position != Vec2(0, 0)
        || display != header.data_window()
        || header.shared_attributes.pixel_aspect != 1.0
        || own.rendering_transform_name.is_some()
        || own.look_modification_transform_name.is_some()
        || own.adopted_neutral.is_some()
        || own.white_luminance.is_some()
        || own.environment_map.is_some()
        || own.multi_view_names.is_some()
        || own.view_name.is_some()
        || header.channels.list.len() != 3
        || header
            .channels
            .list
            .iter()
            .zip(["B", "G", "R"])
            .any(|(channel, name)| {
                !channel.name.eq(name)
                    || channel.sampling != Vec2(1, 1)
                    || !matches!(channel.sample_type, SampleType::F16 | SampleType::F32)
            })
        || !privacy_exr_has_rec709(header)
    {
        return Err(invalid_exr());
    }
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .specific_channels()
        .required("R")
        .required("G")
        .required("B")
        .collect_pixels(
            |size, _| PrivacyExrPixels {
                image: RgbImage::new(size.width() as u32, size.height() as u32),
                seen: vec![0; (width * height).div_ceil(8)],
                written: 0,
                valid: size == Vec2(width, height),
            },
            |pixels, position, (r, g, b)| pixels.write(position, [r, g, b]),
        )
        .first_valid_layer()
        .all_attributes()
        .pedantic()
        .non_parallel()
        .from_buffered(Cursor::new(bytes))
        .map_err(|_| invalid_exr())?;
    let pixels = image.layer_data.channel_data.pixels;
    if !pixels.valid || pixels.written != width * height {
        return Err(invalid_exr());
    }
    Ok(pixels.image)
}

fn display_matrix(chromaticities: Chromaticities) -> Result<Option<Matrix3d>> {
    if chromaticities == SRGB_CHROMATICITIES {
        return Ok(None);
    }
    let point = |Vec2(x, y)| Chromaticity { x, y };
    let white = point(chromaticities.white);
    let primaries = ColorPrimaries {
        red: point(chromaticities.red),
        green: point(chromaticities.green),
        blue: point(chromaticities.blue),
    };
    let source = ColorProfile::colorants_matrix(
        XyY::new(f64::from(white.x), f64::from(white.y), 1.0),
        primaries,
    );
    let display = ColorProfile::new_srgb().rgb_to_xyz_matrix();
    let matrix = display.inverse().mat_mul(source);
    if matrix
        .v
        .iter()
        .flatten()
        .any(|value| !value.is_finite() || value.abs() > 64.0)
    {
        return Err(invalid_exr());
    }
    Ok(Some(matrix))
}

pub(super) fn decode_exr(bytes: &[u8]) -> Result<DynamicImage> {
    let ExrLayer {
        channels: [r, g, b, a],
        chromaticities,
        ..
    } = exr_layer(bytes)?;
    let matrix = chromaticities.map(display_matrix).transpose()?.flatten();
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .specific_channels()
        .required(r.as_str())
        .required(g.as_str())
        .required(b.as_str())
        .optional(a.as_str(), 1.0_f32)
        .collect_pixels(
            |size, _| RgbaImage::new(size.width() as u32, size.height() as u32),
            move |image, pos, (r, g, b, a): (f32, f32, f32, f32)| {
                let alpha = a.clamp(0.0, 1.0);
                let pixel = if alpha > 0.0 {
                    let [r, g, b] = matrix.map_or([r, g, b], |matrix| {
                        matrix
                            .mul_vector(Vector3d {
                                v: [f64::from(r), f64::from(g), f64::from(b)],
                            })
                            .v
                            .map(|value| value as f32)
                    });
                    [
                        srgb(r / alpha),
                        srgb(g / alpha),
                        srgb(b / alpha),
                        (alpha * 255.0).round() as u8,
                    ]
                } else {
                    [0, 0, 0, 0]
                };
                image.put_pixel(pos.x() as u32, pos.y() as u32, Rgba(pixel));
            },
        )
        .first_valid_layer()
        .all_attributes()
        .from_buffered(Cursor::new(bytes))
        .map_err(|_| invalid_exr())?;
    Ok(image.layer_data.channel_data.pixels.into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExrPass {
    pub id: String,
    pub label: String,
    pub channels: Vec<String>,
    pub width: u32,
    pub height: u32,
    pub color: bool,
    #[serde(skip)]
    part: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExrCatalog {
    pub passes: Vec<ExrPass>,
    pub deep_parts: usize,
}

pub(super) fn exr_catalog(input: impl BufRead) -> Result<ExrCatalog> {
    let metadata = MetaData::read_from_buffered(input.take(MAX_EXR_HEADER_BYTES), false)
        .map_err(|_| Error::Invalid("This OpenEXR header could not be read"))?;
    let mut passes = Vec::new();
    let mut deep_parts = 0;
    let mut pixels = 0usize;
    for (part, header) in metadata.headers.iter().enumerate() {
        if header.deep {
            deep_parts += 1;
            continue;
        }
        let width = header.layer_size.width();
        let height = header.layer_size.height();
        let size = width.checked_mul(height).ok_or(Error::Limit)?;
        let block = match header.blocks {
            BlockDescription::ScanLines => {
                width.saturating_mul(header.compression.scan_lines_per_block())
            }
            BlockDescription::Tiles(tiles) => tiles.tile_size.area(),
        };
        pixels = pixels
            .checked_add(size.saturating_mul(header.channels.list.len()))
            .ok_or(Error::Limit)?;
        if size == 0
            || width > MAX_DIMENSION
            || height > MAX_DIMENSION
            || pixels > 110_000_000
            || header.chunk_count > 1_000_000
            || block.saturating_mul(header.channels.bytes_per_pixel) > MAX_EXR_BLOCK_BYTES
        {
            return Err(Error::Limit);
        }
        let part_name = header
            .own_attributes
            .layer_name
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default();
        let mut groups = BTreeMap::<String, Vec<String>>::new();
        for channel in &header.channels.list {
            if channel.sampling != Vec2(1, 1) {
                continue;
            }
            let name = channel.name.to_string();
            let prefix = name
                .rsplit_once('.')
                .map(|(prefix, _)| prefix)
                .unwrap_or_default();
            groups.entry(prefix.into()).or_default().push(name);
        }
        for (prefix, group) in groups {
            let component = |name: &str| {
                group
                    .iter()
                    .find(|channel| channel.rsplit('.').next() == Some(name))
                    .cloned()
            };
            let rgb = component("R")
                .zip(component("G"))
                .zip(component("B"))
                .map(|((r, g), b)| {
                    [Some(r), Some(g), Some(b), component("A")]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                });
            let color = rgb.is_some();
            let label = [part_name.as_str(), prefix.as_str()]
                .into_iter()
                .filter(|name| !name.is_empty())
                .collect::<Vec<_>>()
                .join(" / ");
            let ordered = if let Some(rgb) = rgb {
                rgb
            } else {
                let xyz: Vec<_> = ["X", "Y", "Z", "W"]
                    .into_iter()
                    .filter_map(component)
                    .collect();
                let uv: Vec<_> = ["U", "V"].into_iter().filter_map(component).collect();
                if xyz.len() == group.len() {
                    xyz
                } else if uv.len() == group.len() {
                    uv
                } else if group.len() == 1 {
                    group.clone()
                } else {
                    Vec::new()
                }
            };
            let outputs = if ordered.is_empty() {
                group.into_iter().map(|name| vec![name]).collect::<Vec<_>>()
            } else {
                vec![ordered]
            };
            let split = outputs.len() > 1;
            for channels in outputs {
                let suffix = channels[0].rsplit('.').next().unwrap_or_default();
                let label = if color && label.is_empty() {
                    "RGBA".into()
                } else if label.is_empty() {
                    channels
                        .iter()
                        .map(|name| name.rsplit('.').next().unwrap_or_default())
                        .collect::<Vec<_>>()
                        .join("/")
                } else if split {
                    format!("{label} / {suffix}")
                } else {
                    label.clone()
                };
                let identity = serde_json::to_vec(&(&part_name, &channels))?;
                let id = format!("{:x}", Sha256::digest(identity));
                passes.push(ExrPass {
                    id,
                    label,
                    channels,
                    width: width as u32,
                    height: height as u32,
                    color,
                    part,
                });
            }
        }
    }
    if passes.len() > 128 {
        return Err(Error::Limit);
    }
    Ok(ExrCatalog { passes, deep_parts })
}

pub(super) fn exr_pass(bytes: &[u8], id: &str) -> Result<(Rgba32FImage, bool)> {
    let catalog = exr_catalog(bytes)?;
    if catalog.deep_parts != 0 {
        return Err(Error::Invalid(
            "Deep OpenEXR requires an explicit flatten operation",
        ));
    }
    let pass = catalog
        .passes
        .iter()
        .find(|pass| pass.id == id)
        .ok_or(Error::AssetUnavailable)?;
    crate::editor::dimensions(pass.width, pass.height)?;
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .all_channels()
        .all_layers()
        .all_attributes()
        .from_buffered(Cursor::new(bytes))
        .map_err(|_| invalid_exr())?;
    let layer = image
        .layer_data
        .get(pass.part)
        .ok_or(Error::AssetUnavailable)?;
    let samples: Vec<_> = pass
        .channels
        .iter()
        .map(|name| {
            layer
                .channel_data
                .list
                .iter()
                .find(|channel| channel.name.to_string() == *name)
                .map(|channel| &channel.sample_data)
                .ok_or(Error::AssetUnavailable)
        })
        .collect::<Result<_>>()?;
    let matrix = if pass.color {
        image
            .attributes
            .chromaticities
            .map(display_matrix)
            .transpose()?
            .flatten()
    } else {
        None
    };
    let mut pixels = Rgba32FImage::new(pass.width, pass.height);
    for (index, pixel) in pixels.pixels_mut().enumerate() {
        let sample = |i: usize, fallback| {
            samples.get(i).map_or(fallback, |channel| {
                channel.value_by_flat_index(index).to_f32()
            })
        };
        let mut rgb = if samples.len() == 1 {
            [sample(0, 0.); 3]
        } else {
            [sample(0, 0.), sample(1, 0.), sample(2, 0.)]
        };
        let alpha = if pass.color { sample(3, 1.) } else { 1. };
        if pass.color && alpha > 0. {
            rgb = rgb.map(|value| value / alpha);
        }
        if let Some(matrix) = matrix {
            rgb = matrix
                .mul_vector(Vector3d {
                    v: rgb.map(f64::from),
                })
                .v
                .map(|value| value as f32);
        }
        *pixel = Rgba([rgb[0], rgb[1], rgb[2], alpha]);
    }
    Ok((pixels, pass.color))
}

pub(crate) fn encode_linear_exr(pixels: &Rgba32FImage) -> Result<Vec<u8>> {
    let channels = SpecificChannels::rgba(|at: Vec2<usize>| {
        let [r, g, b, a] = pixels.get_pixel(at.0 as u32, at.1 as u32).0;
        (r * a, g * a, b * a, a)
    });
    let mut image = Image::from_encoded_channels(
        (pixels.width() as usize, pixels.height() as usize),
        Encoding::SMALL_LOSSLESS,
        channels,
    );
    image.attributes.chromaticities = Some(SRGB_CHROMATICITIES);
    let mut output = Cursor::new(Vec::new());
    image
        .write()
        .to_buffered(&mut output)
        .map_err(|_| Error::Invalid("Could not encode the linear OpenEXR"))?;
    Ok(output.into_inner())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawProfile {
    pub camera: String,
    pub profile: String,
    pub white_balance: bool,
    pub width: u32,
    pub height: u32,
}

pub(super) fn raw_profile(bytes: &[u8]) -> Result<RawProfile> {
    let raw = open_raw(bytes)?;
    let info = raw.frame_info();
    let profile = raw
        .embedded_camera_profile()
        .map(|_| "Embedded DNG profile".to_owned())
        .unwrap_or_else(|| format!("{:?}", info.color_matrices.source));
    let [mut width, mut height] = [info.crop.width, info.crop.height];
    if info.orientation.swaps_dimensions() {
        std::mem::swap(&mut width, &mut height);
    }
    Ok(RawProfile {
        camera: format!(
            "{} {}",
            raw.metadata().canonical_make,
            raw.metadata().canonical_model
        )
        .trim()
        .to_owned(),
        profile,
        white_balance: info.white_balance.is_some(),
        width,
        height,
    })
}

pub(super) fn develop_raw(
    bytes: &[u8],
    exposure: f32,
    balance: crate::editor::RawBalance,
) -> Result<Rgba32FImage> {
    let raw = open_raw(bytes)?;
    let f = raw.frame_info();
    crate::editor::dimensions(f.crop.width, f.crop.height)?;
    let options = DecodeOptions {
        output: OutputFormat::LinearRgbF32,
        camera_profile: raw.embedded_camera_profile().map(|mut profile| {
            // Keep the calibration matrices. DNG look tables and curves are bounded
            // by display white and belong after scene-linear processing.
            profile.hue_sat_map = None;
            profile.look_table = None;
            profile.tone_curve = None;
            profile
        }),
        white_balance: match balance {
            crate::editor::RawBalance::AsShot => flashraw::WhiteBalanceMode::AsShot,
            crate::editor::RawBalance::Auto => flashraw::WhiteBalanceMode::Auto,
            crate::editor::RawBalance::Daylight => flashraw::WhiteBalanceMode::Daylight,
        },
        highlights: flashraw::Highlights::Preserve,
        tone: flashraw::Tone::Linear,
        threads: Some(2),
        limits: raw_limits(),
        corruption_policy: CorruptionPolicy::Strict,
        preview_fallback: false,
        ..DecodeOptions::default()
    };
    let frame = raw.decode(options).map_err(|_| invalid_raw())?;
    let RawPixelData::F32(rgb) = frame.data else {
        return Err(invalid_raw());
    };
    let mut image = Rgba32FImage::new(frame.width, frame.height);
    for (pixel, rgb) in image.pixels_mut().zip(rgb.chunks_exact(3)) {
        *pixel = Rgba([rgb[0], rgb[1], rgb[2], 1.]);
    }
    let mut result = DynamicImage::ImageRgba32F(image);
    if let Some(orientation) = Orientation::from_exif(frame.orientation.exif() as u8) {
        result.apply_orientation(orientation);
    }
    let mut pixels = result.into_rgba32f();
    crate::editor::expose_raw(&mut pixels, exposure);
    Ok(pixels)
}

fn raw_limits() -> flashraw::Limits {
    flashraw::Limits::default()
        .with_max_dimension(MAX_DIMENSION as u32)
        .with_max_samples(MAX_RAW_PIXELS * 3)
}

fn invalid_raw() -> Error {
    Error::Invalid("Choose a supported, readable camera RAW file")
}

fn open_raw(bytes: &[u8]) -> Result<FlashRaw<'_>> {
    let raw = FlashRaw::open_with(bytes, raw_limits()).map_err(|_| invalid_raw())?;
    let frame = raw.frame_info();
    if u64::from(frame.width) * u64::from(frame.height) > MAX_RAW_PIXELS {
        return Err(Error::Limit);
    }
    Ok(raw)
}

pub(super) fn decode_raw(
    bytes: &[u8],
    thumbnail_edge: Option<u32>,
    full_resolution: bool,
) -> Result<DynamicImage> {
    let raw = open_raw(bytes)?;
    if let Some(edge) = thumbnail_edge {
        let preview = raw
            .previews()
            .iter()
            .filter(|preview| preview.width.max(preview.height) >= edge)
            .min_by_key(|preview| u64::from(preview.width) * u64::from(preview.height));
        if let Some(preview) = preview
            && let Ok(bytes) = raw.preview_bytes(preview)
            && let Ok(mut image) = decode_image(Cursor::new(bytes), AssetFormat::Jpeg)
        {
            if let Some(orientation) = Orientation::from_exif(preview.orientation.exif() as u8) {
                image.apply_orientation(orientation);
            }
            return Ok(image);
        }
    }
    let options = DecodeOptions {
        output: OutputFormat::Rgba8,
        threads: Some(1),
        demosaic: if full_resolution {
            Demosaic::Bilinear
        } else {
            Demosaic::HalfSize
        },
        limits: raw_limits(),
        corruption_policy: CorruptionPolicy::Strict,
        preview_fallback: true,
        ..DecodeOptions::default()
    };
    let frame = raw.decode(options).map_err(|_| invalid_raw())?;
    let RawPixelData::U8(pixels) = frame.data else {
        return Err(invalid_raw());
    };
    RgbaImage::from_raw(frame.width, frame.height, pixels)
        .map(DynamicImage::from)
        .ok_or_else(invalid_raw)
}

pub(super) fn privacy_raw_display(bytes: &[u8]) -> Result<RgbaImage> {
    let raw = open_raw(bytes)?;
    let crop = raw.frame_info().crop;
    let options = DecodeOptions {
        output: OutputFormat::Rgba8,
        threads: Some(1),
        demosaic: if u64::from(crop.width) * u64::from(crop.height) <= 16_000_000 {
            Demosaic::Bilinear
        } else {
            Demosaic::HalfSize
        },
        color_space: flashraw::ColorSpace::Srgb,
        limits: raw_limits(),
        corruption_policy: CorruptionPolicy::Strict,
        preview_fallback: false,
        ..DecodeOptions::default()
    };
    let frame = raw.decode(options).map_err(|_| invalid_raw())?;
    if frame.source != flashraw::FrameSource::Sensor || !frame.warnings.is_empty() {
        return Err(invalid_raw());
    }
    let RawPixelData::U8(pixels) = frame.data else {
        return Err(invalid_raw());
    };
    RgbaImage::from_raw(frame.width, frame.height, pixels).ok_or_else(invalid_raw)
}

pub(super) fn raw_metadata(
    bytes: &[u8],
    max_exif_bytes: usize,
) -> Result<(u32, u32, Option<Vec<u8>>)> {
    let raw = open_raw(bytes)?;
    let frame = raw.frame_info();
    let (width, height) = if frame.orientation.swaps_dimensions() {
        (frame.crop.height, frame.crop.width)
    } else {
        (frame.crop.width, frame.crop.height)
    };
    let exif = raw.exif_bytes().map(|exif| {
        if exif.len() <= max_exif_bytes {
            exif.to_vec()
        } else {
            Vec::new()
        }
    });
    Ok((width, height, exif))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_exr_round_trips_extended_rgb_with_alpha() {
        let expected = Rgba([2.5, -0.25, 0.375, 0.5]);
        let pixels = Rgba32FImage::from_pixel(8, 4, expected);
        let encoded = encode_linear_exr(&pixels).unwrap();
        let catalog = exr_catalog(encoded.as_slice()).unwrap();
        let (decoded, color) = exr_pass(&encoded, &catalog.passes[0].id).unwrap();
        assert!(color);
        assert_eq!(decoded.get_pixel(0, 0), &expected);
    }

    #[test]
    #[ignore = "requires camera originals via FORGE_RAW_TEST_FILES"]
    fn real_raw_white_balance_preserves_highlight_headroom() {
        let paths = std::env::var_os("FORGE_RAW_TEST_FILES").unwrap();
        let mut recovered_highlights = 0;
        for path in std::env::split_paths(&paths) {
            let bytes = std::fs::read(&path).unwrap();
            let source = open_raw(&bytes).unwrap();
            let decode = |highlights| {
                let frame = source
                    .decode(DecodeOptions {
                        output: OutputFormat::LinearRgbF32,
                        white_balance: flashraw::WhiteBalanceMode::AsShot,
                        highlights,
                        tone: flashraw::Tone::Linear,
                        threads: Some(2),
                        limits: raw_limits(),
                        corruption_policy: CorruptionPolicy::Strict,
                        preview_fallback: false,
                        ..DecodeOptions::default()
                    })
                    .unwrap();
                let RawPixelData::F32(rgb) = frame.data else {
                    panic!("expected Float32 RGB");
                };
                rgb
            };
            let clipped = decode(flashraw::Highlights::Clip);
            let preserved = decode(flashraw::Highlights::Preserve);
            assert_eq!(clipped.len(), preserved.len());
            let peak = |samples: &[f32]| samples.iter().copied().fold(0.0, f32::max);
            let count = clipped
                .chunks_exact(3)
                .zip(preserved.chunks_exact(3))
                .filter(|(old, new)| peak(new) > 1.0 && peak(new) - peak(old) > 0.0001)
                .count();
            println!(
                "{}: clipped peak {:.6}, preserved peak {:.6}, brighter pixels above white {count}",
                path.file_name().unwrap().to_string_lossy(),
                peak(&clipped),
                peak(&preserved),
            );
            recovered_highlights += count;
        }
        assert!(
            recovered_highlights > 0,
            "fixtures must exercise early clipping"
        );
    }

    #[test]
    fn exr_display_selects_combined_pass_and_converts_rgb_and_alpha() {
        let channels = SpecificChannels::build()
            .with_channel("ViewLayer.Ambient.R")
            .with_channel("ViewLayer.Ambient.G")
            .with_channel("ViewLayer.Ambient.B")
            .with_channel("ViewLayer.Combined.R")
            .with_channel("ViewLayer.Combined.G")
            .with_channel("ViewLayer.Combined.B")
            .with_channel("ViewLayer.Combined.A")
            .with_pixel_fn(|_| {
                (
                    0.0_f32, 0.0_f32, 0.0_f32, 0.09_f32, 0.25_f32, 0.5_f32, 0.5_f32,
                )
            });
        let mut file = Cursor::new(Vec::new());
        Image::from_channels((48, 32), channels)
            .write()
            .to_buffered(&mut file)
            .unwrap();
        let bytes = file.into_inner();
        assert_eq!(exr_dimensions(bytes.as_slice()).unwrap(), [48, 32]);
        let pixels = decode_exr(&bytes).unwrap().into_rgba8();
        assert_eq!(pixels.get_pixel(0, 0).0, [118, 188, 255, 128]);
        let catalog = exr_catalog(bytes.as_slice()).unwrap();
        assert_eq!(catalog.passes.len(), 2);
        assert_eq!(catalog.deep_parts, 0);
        let combined = catalog
            .passes
            .iter()
            .find(|pass| pass.label == "ViewLayer.Combined")
            .unwrap();
        let ambient = catalog
            .passes
            .iter()
            .find(|pass| pass.label == "ViewLayer.Ambient")
            .unwrap();
        assert_ne!(combined.id, ambient.id);
        let (combined, color) = exr_pass(&bytes, &combined.id).unwrap();
        assert!(color);
        assert_eq!(combined.get_pixel(0, 0).0, [0.18, 0.5, 1.0, 0.5]);
        assert_eq!(
            exr_pass(&bytes, &ambient.id).unwrap().0.get_pixel(0, 0).0,
            [0.0, 0.0, 0.0, 1.0]
        );
    }

    #[test]
    fn exr_display_decodes_dwaa_pixels() {
        let channels =
            SpecificChannels::rgb(|_| (f16::from_f32(0.18), f16::from_f32(0.5), f16::ONE));
        let encoding = Encoding {
            compression: Compression::DWAA(Some(45.0)),
            ..Encoding::FAST_LOSSLESS
        };
        let mut file = Cursor::new(Vec::new());
        Image::from_encoded_channels((128, 96), encoding, channels)
            .write()
            .to_buffered(&mut file)
            .unwrap();
        let pixels = decode_exr(&file.into_inner()).unwrap().into_rgba8();
        let [r, g, b, a] = pixels.get_pixel(64, 48).0;
        assert!((110..126).contains(&r) && (180..196).contains(&g));
        assert!(b > 248 && a == 255);
    }
}
