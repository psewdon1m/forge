mod fbx;
mod obj;
mod schema;
mod usd;

use std::{collections::BTreeSet, io, ops::Range};

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, metadata::Orientation};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::super::{content_redaction, digest, metadata_cleaner::raster};
use crate::{AssetFormat, Error, Result, assets::image_reader};
use schema::{Accessor, Attribute, Buffer, GeometryUse, Scene, View};

pub(in crate::project) const MAX_SOURCE: u64 = 32 * 1024 * 1024;
pub(in crate::project) const MAX_PLAN: u64 = 16 * 1024;
const MAX_OUTPUT: usize = 64 * 1024 * 1024;
const MAX_TEXTURE_PIXELS: u64 = 32_000_000;
const PROFILE: &str = "forge.privacy.static-glb-rgb8.v1";

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_SCENE_UNSUPPORTED",
        "The scene is outside the verified static glTF profile",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TextureProof {
    width: u32,
    height: u32,
    pixel_sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    json_sha256: String,
    geometry_sha256: String,
    textures: Vec<TextureProof>,
}

fn u32_at(bytes: &[u8], start: usize) -> Result<usize> {
    Ok(u32::from_le_bytes(
        bytes
            .get(start..start + 4)
            .ok_or_else(unsupported)?
            .try_into()
            .unwrap(),
    ) as usize)
}

fn chunk<'a>(bytes: &'a [u8], kind: &[u8; 4]) -> Result<(&'a [u8], &'a [u8])> {
    let size = u32_at(bytes, 0)?;
    let end = size.checked_add(8).ok_or_else(unsupported)?;
    if size % 4 != 0 || bytes.get(4..8) != Some(kind) {
        return Err(unsupported());
    }
    let (body, remainder) = bytes.split_at_checked(end).ok_or_else(unsupported)?;
    Ok((&body[8..], remainder))
}

fn split_glb(bytes: &[u8]) -> Result<(&[u8], &[u8])> {
    if !bytes.starts_with(b"glTF\x02\0\0\0") || u32_at(bytes, 8)? != bytes.len() {
        return Err(unsupported());
    }
    let (json, rest) = chunk(&bytes[12..], b"JSON")?;
    let (bin, tail) = chunk(rest, b"BIN\0")?;
    if !tail.is_empty() {
        return Err(unsupported());
    }
    Ok((json, bin))
}

fn remove_metadata(value: &mut Value) -> Result<()> {
    match value {
        Value::Object(fields) => {
            fields.remove("extras");
            fields.remove("name");
            if let Some(extensions) = fields.remove("extensions")
                && extensions
                    .as_object()
                    .is_none_or(|data| data.keys().any(|key| key != "KHR_xmp_json_ld"))
            {
                return Err(unsupported());
            }
            for child in fields.values_mut() {
                remove_metadata(child)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                remove_metadata(item)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn scene_input(json: &[u8]) -> Result<Scene> {
    if json.len() as u64 > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let mut scene: Value = serde_json::from_slice(json).map_err(|_| unsupported())?;
    let root = scene.as_object_mut().ok_or_else(unsupported)?;
    if root.contains_key("extensionsRequired") {
        return Err(unsupported());
    }
    if let Some(names) = root.remove("extensionsUsed")
        && names.as_array().is_none_or(|items| {
            items
                .iter()
                .any(|item| item.as_str() != Some("KHR_xmp_json_ld"))
        })
    {
        return Err(unsupported());
    }
    let asset = root
        .get_mut("asset")
        .and_then(Value::as_object_mut)
        .ok_or_else(unsupported)?;
    asset.remove("copyright");
    asset.remove("generator");
    remove_metadata(&mut scene)?;
    serde_json::from_value(scene).map_err(|_| unsupported())
}

fn embedded(uri: &str, accepted: &[&str]) -> Result<Vec<u8>> {
    let (kind, body) = uri.split_once(',').ok_or_else(unsupported)?;
    if !accepted.contains(&kind) {
        return Err(unsupported());
    }
    STANDARD.decode(body).map_err(|_| unsupported())
}

fn buffers(scene: &Scene, bin: Option<&[u8]>) -> Result<Vec<Vec<u8>>> {
    scene
        .buffers
        .iter()
        .enumerate()
        .map(|(index, buffer)| {
            let data = if let Some(uri) = &buffer.uri {
                if index == 0 && bin.is_some() {
                    return Err(unsupported());
                }
                embedded(
                    uri,
                    &[
                        "data:application/octet-stream;base64",
                        "data:application/gltf-buffer;base64",
                    ],
                )?
            } else {
                bin.filter(|bytes| {
                    index == 0 && bytes.len().saturating_sub(buffer.byte_length) <= 3
                })
                .ok_or_else(unsupported)?
                .to_vec()
            };
            if buffer.byte_length == 0 || buffer.byte_length > data.len() {
                return Err(unsupported());
            }
            let mut buffer_data = data;
            buffer_data.truncate(buffer.byte_length);
            Ok(buffer_data)
        })
        .collect()
}

fn span(view: &View) -> Result<Range<usize>> {
    let end = view
        .byte_offset
        .checked_add(view.byte_length)
        .ok_or_else(unsupported)?;
    if view.byte_length == 0 {
        return Err(unsupported());
    }
    Ok(view.byte_offset..end)
}

fn host_view<'a>(scene: &Scene, buffers: &'a [Vec<u8>], index: usize) -> Result<&'a [u8]> {
    let view = scene.buffer_views.get(index).ok_or_else(unsupported)?;
    buffers
        .get(view.buffer)
        .and_then(|data| data.get(span(view).ok()?))
        .ok_or_else(unsupported)
}

struct Layout {
    element: usize,
    stride: usize,
    length: usize,
    target: u32,
}

fn layout(accessor: &Accessor, usage: &GeometryUse, view: &View) -> Result<Layout> {
    let target = accessor.target(usage.attribute)?;
    let component = accessor.component_size()?;
    let element = component * accessor.shape.length();
    let stride = view.byte_stride.unwrap_or(element);
    let alignment = if target == 34962 { 4 } else { component };
    if stride < element
        || !stride.is_multiple_of(alignment)
        || (view.byte_stride.is_some() && (target == 34963 || !(4..=252).contains(&stride)))
        || !accessor.byte_offset.is_multiple_of(alignment)
        || !view.byte_offset.is_multiple_of(alignment)
        || view.target.is_some_and(|hint| hint != target)
    {
        return Err(unsupported());
    }
    let length = (accessor.count - 1) * stride + element;
    if accessor
        .byte_offset
        .checked_add(length)
        .is_none_or(|end| end > view.byte_length)
    {
        return Err(unsupported());
    }
    Ok(Layout {
        element,
        stride,
        length,
        target,
    })
}

fn elements<'a>(
    data: &'a [u8],
    accessor: &Accessor,
    layout: &Layout,
) -> Result<impl Iterator<Item = &'a [u8]>> {
    let data = data
        .get(accessor.byte_offset..accessor.byte_offset + layout.length)
        .ok_or_else(unsupported)?;
    Ok(data.chunks(layout.stride).map(|row| &row[..layout.element]))
}

fn scan_values<'a>(
    accessor: &Accessor,
    usage: &GeometryUse,
    rows: impl Iterator<Item = &'a [u8]>,
    hash: &mut Sha256,
) -> Result<()> {
    let size = accessor.component_size()?;
    let mut min = [f64::INFINITY; 4];
    let mut max = [f64::NEG_INFINITY; 4];
    let index_limit = match accessor.component_type {
        5121 => usize::from(u8::MAX),
        5123 => usize::from(u16::MAX),
        _ => u32::MAX as usize,
    }
    .min(usage.vertex_limit);
    hash.update((accessor.count as u64).to_be_bytes());
    for row in rows {
        hash.update(row);
        let mut direction = [0.0; 4];
        for (column, sample) in row.chunks_exact(size).enumerate() {
            let number = match accessor.component_type {
                5121 => f64::from(sample[0]),
                5123 => f64::from(u16::from_le_bytes(sample.try_into().unwrap())),
                5125 => f64::from(u32::from_le_bytes(sample.try_into().unwrap())),
                _ => f64::from(f32::from_le_bytes(sample.try_into().unwrap())),
            };
            if !number.is_finite()
                || usage.attribute.is_none() && number >= index_limit as f64
                || usage.attribute == Some(Attribute::Color0)
                    && accessor.component_type == 5126
                    && !(0.0..=1.0).contains(&number)
            {
                return Err(unsupported());
            }
            min[column] = min[column].min(number);
            max[column] = max[column].max(number);
            direction[column] = number;
        }
        if matches!(
            usage.attribute,
            Some(Attribute::Normal | Attribute::Tangent)
        ) {
            let squared_length = direction[..3]
                .iter()
                .map(|value| value * value)
                .sum::<f64>();
            if (squared_length - 1.0).abs() > 0.02
                || usage.attribute == Some(Attribute::Tangent) && direction[3].abs() != 1.0
            {
                return Err(unsupported());
            }
        }
    }
    for (given, actual) in [(&accessor.min, &min), (&accessor.max, &max)] {
        if let Some(given) = given
            && (given.len() != accessor.shape.length()
                || given.iter().zip(actual).any(|(&a, &b)| {
                    if accessor.component_type == 5126 {
                        a as f32 != b as f32
                    } else {
                        a != b
                    }
                }))
        {
            return Err(unsupported());
        }
    }
    Ok(())
}

fn pack_geometry(
    scene: &mut Scene,
    buffers: &[Vec<u8>],
    output: &mut Vec<u8>,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<View>, String)> {
    let uses = scene.geometry()?;
    let mut hash = Sha256::new();
    let mut packed = Vec::new();
    for (index, (accessor, usage)) in scene.accessors.iter_mut().zip(&uses).enumerate() {
        checkpoint()?;
        let view = scene
            .buffer_views
            .get(accessor.buffer_view)
            .ok_or_else(unsupported)?;
        let layout = layout(accessor, usage, view)?;
        let bytes = buffers
            .get(view.buffer)
            .and_then(|buffer| buffer.get(span(view).ok()?))
            .ok_or_else(unsupported)?;
        scan_values(
            accessor,
            usage,
            elements(bytes, accessor, &layout)?,
            &mut hash,
        )?;
        let stride = if layout.target == 34962 {
            layout.element.next_multiple_of(4)
        } else {
            layout.element
        };
        let position = output.len().next_multiple_of(4);
        let length = accessor.count * stride;
        if position + length > MAX_OUTPUT {
            return Err(Error::Limit);
        }
        output.resize(position, 0);
        for row in elements(bytes, accessor, &layout)? {
            output.extend_from_slice(row);
            output.resize(output.len() + stride - row.len(), 0);
        }
        accessor.buffer_view = index;
        accessor.byte_offset = 0;
        packed.push(View {
            buffer: 0,
            byte_offset: position,
            byte_length: length,
            byte_stride: (stride != layout.element).then_some(stride),
            target: Some(layout.target),
        });
    }
    Ok((packed, format!("{:x}", hash.finalize())))
}

fn image_pixels(mime: &str, image: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    match mime {
        "image/png" => raster::decode_png(image, false).map_err(|_| unsupported()),
        "image/jpeg" if content_redaction::raster::single_jpeg(image) => {
            let mut decoder = image_reader(io::Cursor::new(image), AssetFormat::Jpeg)?
                .into_decoder()
                .map_err(|_| unsupported())?;
            let (width, height) = decoder.dimensions();
            if u64::from(width) * u64::from(height) > 16_000_000 {
                return Err(Error::Limit);
            }
            if decoder.icc_profile().map_err(|_| unsupported())?.is_some()
                || decoder.orientation().map_err(|_| unsupported())? != Orientation::NoTransforms
            {
                return Err(unsupported());
            }
            let rgb = DynamicImage::from_decoder(decoder)
                .map_err(|_| unsupported())?
                .into_rgb8();
            Ok((rgb.width(), rgb.height(), rgb.into_raw()))
        }
        _ => Err(unsupported()),
    }
}

fn pack_images(
    scene: &Scene,
    buffers: &[Vec<u8>],
    output: &mut Vec<u8>,
    texture_budget: &mut u64,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<View>, Vec<TextureProof>)> {
    let mut views = Vec::new();
    let mut proofs = Vec::new();
    let mut pixels = 0_u64;
    let geometry_views = scene
        .accessors
        .iter()
        .map(|accessor| accessor.buffer_view)
        .collect::<std::collections::BTreeSet<_>>();
    for image in &scene.images {
        checkpoint()?;
        let encoded;
        let (mime, data) = match (&image.uri, image.buffer_view) {
            (Some(uri), None) => {
                let (kind, _) = uri.split_once(',').ok_or_else(unsupported)?;
                let mime = match kind {
                    "data:image/png;base64" => "image/png",
                    "data:image/jpeg;base64" => "image/jpeg",
                    _ => return Err(unsupported()),
                };
                if image
                    .mime_type
                    .as_deref()
                    .is_some_and(|declared| declared != mime)
                {
                    return Err(unsupported());
                }
                encoded = embedded(uri, &[kind])?;
                (mime, encoded.as_slice())
            }
            (None, Some(index)) => {
                let candidate = scene.buffer_views.get(index).ok_or_else(unsupported)?;
                let range = span(candidate)?;
                if candidate.target.is_some()
                    || candidate.byte_stride.is_some()
                    || geometry_views.iter().any(|&index| {
                        scene.buffer_views.get(index).is_none_or(|geometry| {
                            geometry.buffer == candidate.buffer
                                && span(geometry).is_ok_and(|geometry| {
                                    range.start < geometry.end && geometry.start < range.end
                                })
                        })
                    })
                {
                    return Err(unsupported());
                }
                (
                    image.mime_type.as_deref().ok_or_else(unsupported)?,
                    host_view(scene, buffers, index)?,
                )
            }
            _ => return Err(unsupported()),
        };
        let format = match mime {
            "image/png" => AssetFormat::Png,
            "image/jpeg" => AssetFormat::Jpeg,
            _ => return Err(unsupported()),
        };
        let dimensions = image_reader(io::Cursor::new(data), format)?
            .into_dimensions()
            .map_err(|_| unsupported())?;
        let image_pixels_count = u64::from(dimensions.0) * u64::from(dimensions.1);
        pixels = pixels.checked_add(image_pixels_count).ok_or(Error::Limit)?;
        if pixels > MAX_TEXTURE_PIXELS {
            return Err(Error::Limit);
        }
        *texture_budget = texture_budget
            .checked_sub(image_pixels_count)
            .ok_or(Error::Limit)?;
        let (width, height, rgb) = image_pixels(mime, data)?;
        if (width, height) != dimensions {
            return Err(unsupported());
        }
        let png = raster::encode_rgb(width, height, &rgb)?;
        let position = output.len().next_multiple_of(4);
        if position + png.bytes.len() > MAX_OUTPUT {
            return Err(Error::Limit);
        }
        output.resize(position, 0);
        output.extend(&png.bytes);
        views.push(View {
            buffer: 0,
            byte_offset: position,
            byte_length: png.bytes.len(),
            byte_stride: None,
            target: None,
        });
        proofs.push(TextureProof {
            width,
            height,
            pixel_sha256: png.pixel_sha256,
        });
    }
    Ok((views, proofs))
}

pub(in crate::project) fn rebuild(
    format: AssetFormat,
    source: &[u8],
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<u8>, Vec<u8>)> {
    let (scene, buffers) = match format {
        AssetFormat::Obj | AssetFormat::Fbx | AssetFormat::Usd => {
            let (scene, geometry) = match format {
                AssetFormat::Obj => obj::read(source, checkpoint)?,
                AssetFormat::Fbx => fbx::read(source, checkpoint)?,
                _ => usd::read(source, checkpoint)?,
            };
            (scene, vec![geometry])
        }
        AssetFormat::Gltf | AssetFormat::Glb => {
            let (json, bin) = if format == AssetFormat::Glb {
                let (json, bin) = split_glb(source)?;
                (json, Some(bin))
            } else {
                (source, None)
            };
            let scene = scene_input(json)?;
            let buffers = buffers(&scene, bin)?;
            (scene, buffers)
        }
        _ => return Err(unsupported()),
    };
    let mut texture_budget = MAX_TEXTURE_PIXELS;
    pack_scene(scene, &buffers, &mut texture_budget, checkpoint)
}

pub(in crate::project) fn rebuild_packaged_obj<'a>(
    source: &[u8],
    path: &'a str,
    lookup: &'a (impl Fn(&str) -> Option<(u32, &'a [u8])> + 'a),
    texture_budget: &mut u64,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<u8>, Vec<u8>, BTreeSet<u32>)> {
    let (scene, geometry, used) = obj::read_packaged(source, path, lookup, checkpoint)?;
    let (bytes, plan) = pack_scene(scene, &[geometry], texture_budget, checkpoint)?;
    Ok((bytes, plan, used))
}

fn pack_scene(
    mut scene: Scene,
    buffers: &[Vec<u8>],
    texture_budget: &mut u64,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut packed = Vec::new();
    // The original accessors remain available for source texture overlap checks.
    let (image_views, textures) =
        pack_images(&scene, buffers, &mut packed, texture_budget, checkpoint)?;
    let mut geometry = Vec::new();
    let (mut views, geometry_sha256) =
        pack_geometry(&mut scene, buffers, &mut geometry, checkpoint)?;
    let image_start = geometry.len().next_multiple_of(4);
    if image_start + packed.len() > MAX_OUTPUT {
        return Err(Error::Limit);
    }
    geometry.resize(image_start, 0);
    geometry.extend(packed);
    views.extend(image_views.into_iter().map(|mut view| {
        view.byte_offset += image_start;
        view
    }));
    for (index, image) in scene.images.iter_mut().enumerate() {
        image.uri = None;
        image.mime_type = Some("image/png".into());
        image.buffer_view = Some(scene.accessors.len() + index);
    }
    scene.buffer_views = views;
    // The final padding is outside the buffer's declared data, as required for GLB.
    let actual_end = scene
        .buffer_views
        .last()
        .ok_or_else(unsupported)?
        .byte_offset
        + scene
            .buffer_views
            .last()
            .ok_or_else(unsupported)?
            .byte_length;
    scene.buffers = vec![Buffer {
        byte_length: actual_end,
        uri: None,
    }];
    let mut json = serde_json::to_vec(&scene)?;
    let plan = serde_json::to_vec(&Plan {
        json_sha256: digest(&json),
        geometry_sha256,
        textures,
    })?;
    json.resize(json.len().next_multiple_of(4), b' ');
    geometry.resize(geometry.len().next_multiple_of(4), 0);
    let total = 28 + json.len() + geometry.len();
    if total > MAX_OUTPUT || plan.len() as u64 > MAX_PLAN {
        return Err(Error::Limit);
    }
    let mut output = Vec::with_capacity(total);
    output.extend(b"glTF\x02\0\0\0");
    output.extend((total as u32).to_le_bytes());
    output.extend((json.len() as u32).to_le_bytes());
    output.extend(b"JSON");
    output.extend(json);
    output.extend((geometry.len() as u32).to_le_bytes());
    output.extend(b"BIN\0");
    output.extend(geometry);
    Ok((output, plan))
}

pub fn verify(
    bytes: &[u8],
    expected: &[u8],
    mut verify_png: impl FnMut(&[u8], u32, u32, &str) -> io::Result<()>,
) -> io::Result<Value> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "GLB_VERIFICATION_FAILED");
    if bytes.len() > MAX_OUTPUT || expected.len() as u64 > MAX_PLAN {
        return Err(invalid());
    }
    let plan: Plan = serde_json::from_slice(expected).map_err(|_| invalid())?;
    let (json, bin) = split_glb(bytes).map_err(|_| invalid())?;
    let scene: Scene = serde_json::from_slice(json).map_err(|_| invalid())?;
    let canonical = serde_json::to_vec(&scene).map_err(|_| invalid())?;
    if !json.starts_with(&canonical)
        || json.len() != canonical.len().next_multiple_of(4)
        || json[canonical.len()..].iter().any(|&byte| byte != b' ')
        || digest(&canonical) != plan.json_sha256
    {
        return Err(invalid());
    }
    let uses = scene.geometry().map_err(|_| invalid())?;
    if scene.buffer_views.len() != scene.accessors.len() + scene.images.len()
        || scene.images.len() != plan.textures.len()
        || scene.buffers.len() != 1
        || scene.buffers[0].uri.is_some()
    {
        return Err(invalid());
    }
    let mut end = 0_usize;
    let mut geometry = Sha256::new();
    let mut pixels = 0_u64;
    for (index, view) in scene.buffer_views.iter().enumerate() {
        let range = span(view).map_err(|_| invalid())?;
        let data = bin.get(range.clone()).ok_or_else(invalid)?;
        if view.buffer != 0
            || range.start != end.next_multiple_of(4)
            || bin[end..range.start].iter().any(|&byte| byte != 0)
        {
            return Err(invalid());
        }
        end = range.end;
        if let Some(accessor) = scene.accessors.get(index) {
            let usage = &uses[index];
            let parsed = layout(accessor, usage, view).map_err(|_| invalid())?;
            let stride = if parsed.target == 34962 {
                parsed.element.next_multiple_of(4)
            } else {
                parsed.element
            };
            if accessor.buffer_view != index
                || accessor.byte_offset != 0
                || view.target != Some(parsed.target)
                || parsed.stride != stride
                || data.len() != accessor.count * stride
                || data
                    .chunks_exact(stride)
                    .any(|sample| sample[parsed.element..].iter().any(|&byte| byte != 0))
            {
                return Err(invalid());
            }
            let values = elements(data, accessor, &parsed).map_err(|_| invalid())?;
            scan_values(accessor, usage, values, &mut geometry).map_err(|_| invalid())?;
        } else {
            let slot = index - scene.accessors.len();
            let image = &scene.images[slot];
            let proof = &plan.textures[slot];
            pixels = pixels
                .checked_add(u64::from(proof.width) * u64::from(proof.height))
                .ok_or_else(invalid)?;
            if pixels > MAX_TEXTURE_PIXELS {
                return Err(invalid());
            }
            if view.target.is_some()
                || view.byte_stride.is_some()
                || image.uri.is_some()
                || image.buffer_view != Some(index)
                || image.mime_type.as_deref() != Some("image/png")
            {
                return Err(invalid());
            }
            verify_png(data, proof.width, proof.height, &proof.pixel_sha256)?;
        }
    }
    if scene.buffers[0].byte_length != end
        || end.next_multiple_of(4) != bin.len()
        || bin[end..].iter().any(|&byte| byte != 0)
        || format!("{:x}", geometry.finalize()) != plan.geometry_sha256
    {
        return Err(invalid());
    }
    Ok(serde_json::json!({
        "profile": PROFILE, "sha256": digest(bytes), "bytes": bytes.len(), "approvedDigest": digest(expected)
    }))
}
