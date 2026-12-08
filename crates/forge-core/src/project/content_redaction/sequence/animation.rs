use std::io::{Cursor, Write};

use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, Rgba, RgbaImage,
    codecs::{gif::GifDecoder, webp::WebPDecoder},
    metadata::Orientation,
};

use super::{Error, MAX_STATES, Packet, Result, check_dimensions, invalid, unsupported};
use crate::project::metadata_cleaner::raster::check_color_and_orientation;

pub(super) fn gif(source: &[u8], output: impl Write) -> Result<()> {
    let count = gif_frames(source)?;
    let mut decoder = GifDecoder::new(Cursor::new(source)).map_err(invalid)?;
    let (width, height) = decoder.dimensions();
    check_dimensions(width, height)?;
    if decoder.icc_profile().map_err(invalid)?.is_some() {
        return Err(unsupported());
    }
    frames(decoder, output, count, count > 1)
}

fn gif_frames(source: &[u8]) -> Result<u32> {
    let mut bytes = source;
    let header = take(&mut bytes, 13)?;
    if !matches!(&header[..6], b"GIF87a" | b"GIF89a") {
        return Err(unsupported());
    }
    let width = u32::from(little_u16(&header[6..8]));
    let height = u32::from(little_u16(&header[8..10]));
    check_dimensions(width, height)?;
    gif_palette(&mut bytes, header[10])?;
    let mut count = 0;
    loop {
        match take(&mut bytes, 1)?[0] {
            0x3b if bytes.is_empty() && count > 0 => return Ok(count),
            0x2c => {
                let frame = take(&mut bytes, 9)?;
                let x = u32::from(little_u16(&frame[..2]));
                let y = u32::from(little_u16(&frame[2..4]));
                let w = u32::from(little_u16(&frame[4..6]));
                let h = u32::from(little_u16(&frame[6..8]));
                if w == 0 || h == 0 || x + w > width || y + h > height {
                    return Err(unsupported());
                }
                gif_palette(&mut bytes, frame[8])?;
                if !(2..=8).contains(&take(&mut bytes, 1)?[0]) {
                    return Err(unsupported());
                }
                gif_subblocks(&mut bytes)?;
                count += 1;
                if count > MAX_STATES {
                    return Err(Error::Limit);
                }
            }
            0x21 => match take(&mut bytes, 1)?[0] {
                0xf9 => {
                    let control = take(&mut bytes, 6)?;
                    if control[0] != 4 || control[5] != 0 || (control[1] >> 2) & 7 > 3 {
                        return Err(unsupported());
                    }
                }
                0xff => {
                    if take(&mut bytes, 1)?[0] != 11 || take(&mut bytes, 11)? == b"ICCRGBG1012" {
                        return Err(unsupported());
                    }
                    gif_subblocks(&mut bytes)?;
                }
                0xfe => gif_subblocks(&mut bytes)?,
                // The GIF text extension is a separate display state.
                _ => return Err(unsupported()),
            },
            _ => return Err(unsupported()),
        }
    }
}

fn gif_palette(bytes: &mut &[u8], packed: u8) -> Result<()> {
    if packed & 0x80 != 0 {
        take(bytes, 3 * (2 << (packed & 7)))?;
    }
    Ok(())
}

fn gif_subblocks(bytes: &mut &[u8]) -> Result<()> {
    loop {
        let size = usize::from(take(bytes, 1)?[0]);
        if size == 0 {
            return Ok(());
        }
        take(bytes, size)?;
    }
}

fn take<'a>(bytes: &mut &'a [u8], size: usize) -> Result<&'a [u8]> {
    let (part, remaining) = bytes.split_at_checked(size).ok_or_else(unsupported)?;
    *bytes = remaining;
    Ok(part)
}

fn little_u16(bytes: &[u8]) -> u16 {
    u16::from_le_bytes(bytes.try_into().unwrap())
}
fn little_u32(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes.try_into().unwrap())
}

pub(super) fn webp(source: &[u8], output: impl Write) -> Result<()> {
    let animation = webp_anim_frames(source)?;
    let mut decoder = WebPDecoder::new(Cursor::new(source)).map_err(invalid)?;
    let (width, height) = decoder.dimensions();
    check_dimensions(width, height)?;
    if decoder.icc_profile().map_err(invalid)?.is_some()
        || decoder.has_animation() == animation.is_empty()
    {
        return Err(unsupported());
    }
    let orientation = decoder.orientation().map_err(invalid)?;
    if !animation.is_empty() {
        if orientation != Orientation::NoTransforms {
            return Err(unsupported());
        }
        return webp_animation(width, height, &animation, output);
    }
    let mut image = DynamicImage::from_decoder(decoder).map_err(invalid)?;
    image.apply_orientation(orientation);
    let mut packet = Packet::new(output, false)?;
    packet.page(&image.into_rgba8())?;
    packet.finish(Some(1))
}

fn webp_anim_frames(mut bytes: &[u8]) -> Result<Vec<&[u8]>> {
    let size = bytes.len() as u64;
    let header = take(&mut bytes, 12)?;
    if &header[..4] != b"RIFF"
        || &header[8..] != b"WEBP"
        || u64::from(little_u32(&header[4..8])) + 8 != size
    {
        return Err(unsupported());
    }
    let mut frames = Vec::new();
    let mut stills = 0;
    let mut animation = false;
    while !bytes.is_empty() {
        let (kind, chunk) = webp_chunk(&mut bytes)?;
        match &kind {
            b"ANIM" if !animation && frames.is_empty() && chunk.len() == 6 => animation = true,
            b"ANMF" if animation && chunk.len() >= 16 => {
                frames.push(chunk);
                if frames.len() > MAX_STATES as usize {
                    return Err(Error::Limit);
                }
            }
            b"VP8 " | b"VP8L" => stills += 1,
            b"VP8X" | b"ALPH" | b"EXIF" | b"XMP " => {}
            _ => return Err(unsupported()),
        }
    }
    if animation && !frames.is_empty() && stills == 0
        || !animation && frames.is_empty() && stills == 1
    {
        Ok(frames)
    } else {
        Err(unsupported())
    }
}

fn webp_chunk<'a>(bytes: &mut &'a [u8]) -> Result<([u8; 4], &'a [u8])> {
    let header = take(bytes, 8)?;
    let length = little_u32(&header[4..]) as usize;
    let chunk = take(bytes, length)?;
    if !length.is_multiple_of(2) && take(bytes, 1)?[0] != 0 {
        return Err(unsupported());
    }
    Ok((header[..4].try_into().unwrap(), chunk))
}

fn webp_animation(width: u32, height: u32, frames: &[&[u8]], output: impl Write) -> Result<()> {
    let mut canvas = RgbaImage::new(width, height);
    let mut packet = Packet::new(output, true)?;
    for frame in frames {
        let x = little_u24(&frame[..3]) * 2;
        let y = little_u24(&frame[3..6]) * 2;
        let w = little_u24(&frame[6..9]) + 1;
        let h = little_u24(&frame[9..12]) + 1;
        let flags = frame[15];
        if x + w > width || y + h > height || flags > 3 {
            return Err(unsupported());
        }
        let decoded = webp_tile(&frame[16..], w, h)?;
        for (dx, dy, &pixel) in decoded.enumerate_pixels() {
            let target = canvas.get_pixel_mut(x + dx, y + dy);
            *target = if flags & 2 == 0 {
                source_over(*target, pixel)
            } else {
                pixel
            };
        }
        packet.page(&canvas)?;
        if flags & 1 != 0 {
            clear(&mut canvas, x, y, w, h);
        }
    }
    packet.finish(Some(frames.len() as u32))
}

fn webp_tile(bytes: &[u8], width: u32, height: u32) -> Result<RgbaImage> {
    let mut remainder = bytes;
    let (kind, _) = webp_chunk(&mut remainder)?;
    let alpha = match &kind {
        b"VP8L" | b"VP8 " => false,
        b"ALPH" if webp_chunk(&mut remainder)?.0 == *b"VP8 " => true,
        _ => return Err(unsupported()),
    };
    if !remainder.is_empty() {
        return Err(unsupported());
    }
    // ANMF embeds a still WebP bitstream. Wrap exactly those chunks so the
    // existing decoder handles both VP8L and VP8 with a separate alpha chunk.
    let mut still = Vec::with_capacity(30 + bytes.len());
    still.extend_from_slice(b"RIFF");
    still.extend_from_slice(&(4 + bytes.len() as u32 + if alpha { 18 } else { 0 }).to_le_bytes());
    still.extend_from_slice(b"WEBP");
    if alpha {
        still.extend_from_slice(b"VP8X\x0a\0\0\0\x10\0\0\0");
        still.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
        still.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    }
    still.extend_from_slice(bytes);
    let decoder = WebPDecoder::new(Cursor::new(still)).map_err(invalid)?;
    if decoder.dimensions() != (width, height) {
        return Err(unsupported());
    }
    Ok(DynamicImage::from_decoder(decoder)
        .map_err(invalid)?
        .into_rgba8())
}

fn little_u24(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0])
}

fn frames<'a>(
    decoder: impl AnimationDecoder<'a>,
    output: impl Write,
    count: u32,
    animated: bool,
) -> Result<()> {
    let mut packet = Packet::new(output, animated)?;
    for frame in decoder.into_frames() {
        packet.page(&frame.map_err(invalid)?.into_buffer())?;
    }
    packet.finish(Some(count))
}

pub(super) fn apng(source: &[u8], output: impl Write) -> Result<()> {
    let mut decoder = png::Decoder::new(Cursor::new(source));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(invalid)?;
    let info = reader.info();
    check_color_and_orientation(info).map_err(invalid)?;
    let (width, height) = (info.width, info.height);
    check_dimensions(width, height)?;
    let animation = info.animation_control.ok_or_else(unsupported)?;
    if animation.num_frames == 0 {
        return Err(unsupported());
    }
    let poster = info.frame_control.is_none();
    let count = animation
        .num_frames
        .checked_add(u32::from(poster))
        .ok_or(Error::Limit)?;
    if !(1..=MAX_STATES).contains(&count) {
        return Err(Error::Limit);
    }
    let mut frame = vec![0; reader.output_buffer_size().ok_or(Error::Limit)?];
    let mut canvas = RgbaImage::new(width, height);
    let mut packet = Packet::new(output, true)?;
    for index in 0..count {
        let info = reader.next_frame(&mut frame).map_err(invalid)?;
        let control = reader.info().frame_control;
        if index == 0 && poster {
            paint(&mut canvas, &frame, &info, 0, 0, png::BlendOp::Source)?;
            packet.page(&canvas)?;
            canvas.as_mut().fill(0);
            continue;
        }
        let control = control.ok_or_else(unsupported)?;
        let (x, y) = (control.x_offset, control.y_offset);
        if x.checked_add(info.width).is_none_or(|right| right > width)
            || y.checked_add(info.height)
                .is_none_or(|bottom| bottom > height)
        {
            return Err(unsupported());
        }
        let restore = (control.dispose_op == png::DisposeOp::Previous).then(|| canvas.clone());
        paint(&mut canvas, &frame, &info, x, y, control.blend_op)?;
        packet.page(&canvas)?;
        if let Some(previous) = restore {
            canvas = previous;
        } else if control.dispose_op == png::DisposeOp::Background {
            clear(&mut canvas, x, y, info.width, info.height);
        }
    }
    reader.finish().map_err(invalid)?;
    check_color_and_orientation(reader.info()).map_err(invalid)?;
    check_apng_inventory(source, animation.num_frames)?;
    packet.finish(Some(count))
}

fn check_apng_inventory(mut bytes: &[u8], expected: u32) -> Result<()> {
    take(&mut bytes, 8)?;
    let mut control = false;
    let mut image = false;
    let mut frames = 0;
    loop {
        let header = take(&mut bytes, 8)?;
        let size = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        take(&mut bytes, size.checked_add(4).ok_or(Error::Limit)?)?;
        match &header[4..] {
            b"acTL" if !control && !image && size == 8 => control = true,
            b"IDAT" if control => image = true,
            b"fcTL" if control && size == 26 => frames += 1,
            b"fdAT" if image && frames > 0 && size >= 4 => {}
            b"IEND" if image && size == 0 && frames == expected && bytes.is_empty() => {
                return Ok(());
            }
            b"acTL" | b"IDAT" | b"fcTL" | b"fdAT" | b"IEND" => return Err(unsupported()),
            _ => {}
        }
    }
}

fn paint(
    canvas: &mut RgbaImage,
    bytes: &[u8],
    frame: &png::OutputInfo,
    x: u32,
    y: u32,
    blend: png::BlendOp,
) -> Result<()> {
    if frame.bit_depth != png::BitDepth::Eight || frame.color_type == png::ColorType::Indexed {
        return Err(unsupported());
    }
    for (index, sample) in bytes[..frame.buffer_size()]
        .chunks_exact(frame.color_type.samples())
        .enumerate()
    {
        let pixel = match *sample {
            [g] => Rgba([g, g, g, 255]),
            [g, a] => Rgba([g, g, g, a]),
            [r, g, b] => Rgba([r, g, b, 255]),
            [r, g, b, a] => Rgba([r, g, b, a]),
            _ => return Err(unsupported()),
        };
        let index = index as u32;
        let target = canvas.get_pixel_mut(x + index % frame.width, y + index / frame.width);
        match blend {
            png::BlendOp::Source => *target = pixel,
            png::BlendOp::Over => *target = source_over(*target, pixel),
        }
    }
    Ok(())
}

fn clear(canvas: &mut RgbaImage, x: u32, y: u32, width: u32, height: u32) {
    for row in y..y + height {
        for column in x..x + width {
            canvas.put_pixel(column, row, Rgba([0; 4]));
        }
    }
}

fn source_over(background: Rgba<u8>, foreground: Rgba<u8>) -> Rgba<u8> {
    if foreground[3] == 0 {
        return background;
    }
    if foreground[3] == 255 || background[3] == 0 {
        return foreground;
    }
    let top = u32::from(foreground[3]) * 255;
    let bottom = u32::from(background[3]) * (255 - u32::from(foreground[3]));
    let alpha = top + bottom;
    let channel = |index: usize| {
        ((u32::from(foreground[index]) * top + u32::from(background[index]) * bottom + alpha / 2)
            / alpha) as u8
    };
    Rgba([
        channel(0),
        channel(1),
        channel(2),
        ((alpha + 127) / 255) as u8,
    ])
}
