use flate2::{Decompress, FlushDecompress, Status};
use image::RgbImage;
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};

use super::{Error, Result};

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "A complete RGB8 Photoshop composite is unavailable",
    )
}

fn u16_at(bytes: &[u8], at: usize) -> Result<u16> {
    Ok(u16::from_be_bytes(
        bytes
            .get(at..at + 2)
            .ok_or_else(unsupported)?
            .try_into()
            .unwrap(),
    ))
}

fn u32_at(bytes: &[u8], at: usize) -> Result<usize> {
    Ok(u32::from_be_bytes(
        bytes
            .get(at..at + 4)
            .ok_or_else(unsupported)?
            .try_into()
            .unwrap(),
    ) as usize)
}

fn section(bytes: &[u8]) -> Result<(&[u8], &[u8])> {
    let end = 4_usize
        .checked_add(u32_at(bytes, 0)?)
        .filter(|&end| end <= bytes.len())
        .ok_or_else(unsupported)?;
    Ok((&bytes[4..end], &bytes[end..]))
}

fn resources(mut bytes: &[u8], layered: bool) -> Result<Option<&[u8]>> {
    let (mut real_merge, mut profile) = (None, None);
    let mut count = 0;
    while !bytes.is_empty() {
        count += 1;
        if count > 4096 || !bytes.starts_with(b"8BIM") {
            return Err(unsupported());
        }
        let id = u16_at(bytes, 4)?;
        let name_length = usize::from(*bytes.get(6).ok_or_else(unsupported)?);
        let name_end = 6 + (1 + name_length).next_multiple_of(2);
        let payload = bytes.get(name_end..).ok_or_else(unsupported)?;
        let size = u32_at(payload, 0)?;
        let (data, remainder) = section(payload)?;
        bytes = remainder.get(size % 2..).ok_or_else(unsupported)?;
        match id {
            1039 => {
                if data.is_empty() || data.len() > 1024 * 1024 || profile.replace(data).is_some() {
                    return Err(unsupported());
                }
            }
            1057 => {
                if u32_at(data, 0)? != 1 || real_merge.replace(data.get(4) == Some(&1)).is_some() {
                    return Err(unsupported());
                }
            }
            1058 | 1059 => {
                let exif = exif::Reader::new()
                    .read_raw(data.strip_prefix(b"Exif\0\0").unwrap_or(data).to_vec())
                    .map_err(|_| unsupported())?;
                if exif
                    .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
                    .is_some_and(|field| field.value.get_uint(0) != Some(1))
                {
                    return Err(unsupported());
                }
            }
            _ => {}
        }
    }
    if real_merge == Some(false) || layered && real_merge != Some(true) {
        return Err(unsupported());
    }
    Ok(profile)
}

fn unpack_row(mut encoded: &[u8], output: &mut Vec<u8>, width: usize) -> Result<()> {
    let end = output.len() + width;
    while let Some((&code, rest)) = encoded.split_first() {
        encoded = rest;
        match code {
            0..=127 => {
                let count = usize::from(code) + 1;
                if output.len() + count > end {
                    return Err(unsupported());
                }
                output.extend_from_slice(encoded.get(..count).ok_or_else(unsupported)?);
                encoded = &encoded[count..];
            }
            129..=255 => {
                let count = 257 - usize::from(code);
                if output.len() + count > end {
                    return Err(unsupported());
                }
                let (&value, rest) = encoded.split_first().ok_or_else(unsupported)?;
                output.resize(output.len() + count, value);
                encoded = rest;
            }
            128 => {}
        }
    }
    if output.len() != end {
        return Err(unsupported());
    }
    Ok(())
}

fn planar(compression: u16, mut bytes: &[u8], width: usize, height: usize) -> Result<Vec<u8>> {
    let expected = width * height * 3;
    match compression {
        0 if bytes.len() == expected => Ok(bytes.to_vec()),
        1 => {
            let table_size = height * 3 * 2;
            let table = bytes.get(..table_size).ok_or_else(unsupported)?;
            bytes = &bytes[table_size..];
            let mut output = Vec::with_capacity(expected);
            for row in table.chunks_exact(2) {
                let size = usize::from(u16::from_be_bytes(row.try_into().unwrap()));
                unpack_row(
                    bytes.get(..size).ok_or_else(unsupported)?,
                    &mut output,
                    width,
                )?;
                bytes = &bytes[size..];
            }
            if !bytes.is_empty() {
                return Err(unsupported());
            }
            Ok(output)
        }
        2 | 3 => {
            let mut decoder = Decompress::new(true);
            let mut output = vec![0; expected + 1];
            if decoder
                .decompress(bytes, &mut output, FlushDecompress::Finish)
                .map_err(|_| unsupported())?
                != Status::StreamEnd
                || decoder.total_out() != expected as u64
                || decoder.total_in() != bytes.len() as u64
            {
                return Err(unsupported());
            }
            output.truncate(expected);
            if compression == 3 {
                for row in output.chunks_exact_mut(width) {
                    for column in 1..row.len() {
                        row[column] = row[column].wrapping_add(row[column - 1]);
                    }
                }
            }
            Ok(output)
        }
        _ => Err(unsupported()),
    }
}

pub(in crate::project) fn render(bytes: &[u8]) -> Result<RgbImage> {
    if !bytes.starts_with(b"8BPS\0\x01")
        || bytes.get(6..12) != Some(&[0; 6])
        || u16_at(bytes, 12)? != 3
        || u16_at(bytes, 22)? != 8
        || u16_at(bytes, 24)? != 3
    {
        return Err(unsupported());
    }
    let (width, height) = (u32_at(bytes, 18)?, u32_at(bytes, 14)?);
    if !(1..=19_200).contains(&width)
        || !(1..=19_200).contains(&height)
        || width * height > 16_000_000
    {
        return Err(Error::Limit);
    }
    let (color, remaining) = section(bytes.get(26..).ok_or_else(unsupported)?)?;
    let (image_resources, remaining) = section(remaining)?;
    let (layers, image) = section(remaining)?;
    if !color.is_empty() {
        return Err(unsupported());
    }
    let profile = resources(image_resources, !layers.is_empty())?;
    let channels = planar(u16_at(image, 0)?, &image[2..], width, height)?;
    let pixels = width * height;
    let rgb: Vec<u8> = (0..pixels)
        .flat_map(|i| [channels[i], channels[i + pixels], channels[i + 2 * pixels]])
        .collect();
    let rgb = match profile {
        Some(profile) => {
            let profile = ColorProfile::new_from_slice(profile).map_err(|_| unsupported())?;
            if profile.color_space != DataColorSpace::Rgb {
                return Err(unsupported());
            }
            let transform = profile
                .create_transform_8bit(
                    Layout::Rgb,
                    &ColorProfile::new_srgb(),
                    Layout::Rgb,
                    TransformOptions::default(),
                )
                .map_err(|_| unsupported())?;
            let mut output = vec![0; rgb.len()];
            transform
                .transform(&rgb, &mut output)
                .map_err(|_| unsupported())?;
            output
        }
        None => rgb,
    };
    RgbImage::from_raw(width as u32, height as u32, rgb).ok_or_else(unsupported)
}
