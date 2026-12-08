mod animation;

pub(in crate::project) use animation::{Playback, playback};

use std::{
    io::{self, Cursor, Read, Seek, SeekFrom, Write},
    ops::Range,
    process::Stdio,
    time::Duration,
};

use image::{DynamicImage, GrayImage, RgbImage, RgbaImage, metadata::Orientation};
use tiff::{
    ColorType,
    decoder::{Decoder, DecodingResult},
    tags::Tag,
};

use super::{AssetFormat, Error, Project, Result, SourceFile, raster, unsupported};
use crate::{
    local_tool::{Scratch, ToolOutput, run_bounded},
    project::metadata_cleaner::ephemeral,
};

pub(in crate::project) const MAX_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
pub(in crate::project) const MAX_RAW_SOURCE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_STATES: u32 = 128;
const ARGUMENT: &str = "--render-privacy-raster";

pub(super) fn renderer(format: AssetFormat) -> Option<&'static str> {
    match format {
        AssetFormat::Png => Some("forge-apng-visible-states-v1/png-0.18.1"),
        AssetFormat::Gif => Some("forge-gif-visible-states-v1/image-0.25.10"),
        AssetFormat::Webp => Some("forge-webp-visible-states-v1/image-0.25.10"),
        AssetFormat::Tiff => Some("forge-tiff-visible-pages-v1/tiff-0.11.3"),
        _ => None,
    }
}

pub(in crate::project) fn source_supported(
    project: &Project,
    source: &SourceFile,
    format: AssetFormat,
) -> bool {
    match format {
        AssetFormat::Png => source
            .open_for_inspection(project)
            .is_ok_and(|(_, mut file)| png_is_animated(&mut file, source.bytes()).unwrap_or(false)),
        _ => renderer(format).is_some(),
    }
}

fn png_is_animated(input: &mut (impl Read + Seek), length: u64) -> io::Result<bool> {
    let mut header = [0; 8];
    if length < 8 {
        return Ok(false);
    }
    input.read_exact(&mut header)?;
    if header != *b"\x89PNG\r\n\x1a\n" {
        return Ok(false);
    }
    let mut offset = 8;
    for _ in 0..4096 {
        if offset + 12 > length {
            return Ok(false);
        }
        input.read_exact(&mut header)?;
        let size = u64::from(u32::from_be_bytes(header[..4].try_into().unwrap()));
        offset += size + 12;
        if offset > length {
            return Ok(false);
        }
        match &header[4..] {
            b"acTL" => return Ok(true),
            b"IDAT" | b"IEND" => return Ok(false),
            _ => {
                input.seek(SeekFrom::Current(size as i64 + 4))?;
            }
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "too many PNG chunks before image data",
    ))
}

// Include malformed or misplaced animation chunks so a failed animation
// cannot fall back to a successful export of the default PNG image.
pub(in crate::project) fn png_has_animation_chunks(bytes: &[u8]) -> bool {
    let Some(mut chunks) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    while let Some(header) = chunks.get(..8) {
        match &header[4..] {
            b"acTL" | b"fcTL" | b"fdAT" => return true,
            b"IEND" => return false,
            _ => {}
        }
        let size = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let Some(rest) = size.checked_add(12).and_then(|length| chunks.get(length..)) else {
            return false;
        };
        chunks = rest;
    }
    false
}

pub(super) fn prepare(source: &[u8], format: AssetFormat) -> Result<Vec<u8>> {
    prepare_observed(source, format, &mut || Ok(()))
}

pub(in crate::project) fn prepare_observed(
    source: &[u8],
    format: AssetFormat,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<Vec<u8>> {
    let scratch = Scratch::empty("render.bin")?;
    let mut input = ephemeral()?;
    input.write_all(source)?;
    input.rewind()?;
    let tool = run_bounded(
        &std::env::current_exe()?,
        &scratch.directory,
        &[ARGUMENT, format.suffix()],
        Stdio::from(input),
        (Duration::from_secs(30), MAX_BYTES + 1),
        observe,
    )?;
    match tool {
        ToolOutput::Complete(mut bytes) => match bytes.pop() {
            Some(0) if bytes.starts_with(b"FRG1") && bytes.len() > 8 => Ok(bytes),
            Some(1) => Err(Error::Limit),
            _ => Err(unsupported()),
        },
        ToolOutput::OutputLimit | ToolOutput::TimedOut => Err(Error::Limit),
        ToolOutput::Failed => Err(unsupported()),
    }
}

pub(crate) fn psb_display(
    source: &[u8],
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<DynamicImage> {
    single_rgb(source, AssetFormat::Psb, observe).map(DynamicImage::ImageRgb8)
}

pub(super) fn single_rgb(
    source: &[u8],
    format: AssetFormat,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<RgbImage> {
    let packet = prepare_observed(source, format, observe)?;
    let sequence = read_packet(&packet)?;
    let [page] = sequence.pages.as_slice() else {
        return Err(unsupported());
    };
    if sequence.animated {
        return Err(unsupported());
    }
    RgbImage::from_raw(page.width, page.height, page.rgb.to_vec()).ok_or_else(unsupported)
}

pub fn run_raster_redaction_worker(
    format: Option<&str>,
    input: impl Read,
    mut output: impl Write,
) -> io::Result<()> {
    let limit = if format == Some("raw") {
        MAX_RAW_SOURCE_BYTES
    } else {
        MAX_SOURCE_BYTES
    };
    let mut bytes = Vec::new();
    input.take(limit + 1).read_to_end(&mut bytes)?;
    let result = if bytes.len() as u64 > limit {
        Err(Error::Limit)
    } else {
        match format {
            Some("png") if png_has_animation_chunks(&bytes) => animation::apng(&bytes, &mut output),
            Some("png") => still(&bytes, AssetFormat::Png, &mut output),
            Some("jpg" | "jpeg") => still(&bytes, AssetFormat::Jpeg, &mut output),
            Some("gif") => animation::gif(&bytes, &mut output),
            Some("webp") => animation::webp(&bytes, &mut output),
            Some("tiff") => tiff(&bytes, &mut output),
            Some(kind @ ("psd" | "psb")) => {
                crate::project::metadata_cleaner::composite::render(&bytes, kind == "psb").and_then(
                    |image| rgb_packet(image.width(), image.height(), image.as_raw(), &mut output),
                )
            }
            Some("exr") => crate::assets::privacy_exr_display(&bytes).and_then(|image| {
                rgb_packet(image.width(), image.height(), image.as_raw(), &mut output)
            }),
            Some("raw") => crate::assets::privacy_raw_display(&bytes).and_then(|image| {
                let mut packet = Packet::new(&mut output, false)?;
                packet.page(&image)?;
                packet.finish(Some(1))
            }),
            _ => Err(unsupported()),
        }
    };
    output.write_all(&[match result {
        Ok(()) => 0,
        Err(Error::Limit) => 1,
        Err(_) => 2,
    }])?;
    output.flush()
}

fn still(bytes: &[u8], format: AssetFormat, output: impl Write) -> Result<()> {
    let (width, height, rgb) = raster::render(bytes, format)?;
    rgb_packet(width, height, &rgb, output)
}

fn rgb_packet(width: u32, height: u32, rgb: &[u8], output: impl Write) -> Result<()> {
    let mut packet = Packet::new(output, false)?;
    packet.start_page(width, height)?;
    packet.output.write_all(rgb)?;
    packet.finish(Some(1))
}

pub(in crate::project) struct RenderedPage<'a> {
    pub width: u32,
    pub height: u32,
    pub rgb: &'a [u8],
}

pub(in crate::project) struct RenderedSequence<'a> {
    pub animated: bool,
    pub pages: Vec<RenderedPage<'a>>,
}

pub(super) struct PacketPage {
    pub width: u32,
    pub height: u32,
    pub pixels: Range<usize>,
}

pub(in crate::project) fn read_packet(packet: &[u8]) -> Result<RenderedSequence<'_>> {
    let (animated, layout) = packet_layout(packet)?;
    let pages = layout
        .into_iter()
        .map(|page| RenderedPage {
            width: page.width,
            height: page.height,
            rgb: &packet[page.pixels],
        })
        .collect();
    Ok(RenderedSequence { animated, pages })
}

pub(super) fn packet_layout(packet: &[u8]) -> Result<(bool, Vec<PacketPage>)> {
    let (header, mut remaining) = packet.split_at_checked(8).ok_or_else(unsupported)?;
    let animated = match header {
        b"FRG1\0\0\0\0" => false,
        b"FRG1\0\0\0\x01" => true,
        _ => return Err(unsupported()),
    };
    let mut pages = Vec::new();
    while !remaining.is_empty() {
        if pages.len() == MAX_STATES as usize {
            return Err(Error::Limit);
        }
        let (header, rest) = remaining.split_at_checked(8).ok_or_else(unsupported)?;
        let width = u32::from_be_bytes(header[..4].try_into().unwrap());
        let height = u32::from_be_bytes(header[4..].try_into().unwrap());
        check_dimensions(width, height)?;
        let start = packet.len() - rest.len();
        let (_, rest) = rest
            .split_at_checked(width as usize * height as usize * 3)
            .ok_or_else(unsupported)?;
        pages.push(PacketPage {
            width,
            height,
            pixels: start..packet.len() - rest.len(),
        });
        remaining = rest;
    }
    if pages.is_empty() {
        return Err(unsupported());
    }
    Ok((animated, pages))
}

struct Packet<W> {
    output: W,
    pages: u32,
    bytes: u64,
}

impl<W: Write> Packet<W> {
    fn new(mut output: W, animated: bool) -> Result<Self> {
        output.write_all(b"FRG1")?;
        output.write_all(&u32::from(animated).to_be_bytes())?;
        Ok(Self {
            output,
            pages: 0,
            bytes: 8,
        })
    }

    fn page(&mut self, rgba: &RgbaImage) -> Result<()> {
        let (width, height) = rgba.dimensions();
        self.start_page(width, height)?;
        let mut row = Vec::with_capacity(width as usize * 3);
        for pixels in rgba.as_raw().chunks_exact(width as usize * 4) {
            row.clear();
            for pixel in pixels.chunks_exact(4) {
                let alpha = u16::from(pixel[3]);
                row.extend(pixel[..3].iter().map(|&value| {
                    ((u16::from(value) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
                }));
            }
            self.output.write_all(&row)?;
        }
        Ok(())
    }

    fn start_page(&mut self, width: u32, height: u32) -> Result<()> {
        check_dimensions(width, height)?;
        self.pages += 1;
        self.bytes += 8 + u64::from(width) * u64::from(height) * 3;
        if self.pages > MAX_STATES || self.bytes > MAX_BYTES {
            return Err(Error::Limit);
        }
        self.output.write_all(&width.to_be_bytes())?;
        self.output.write_all(&height.to_be_bytes())?;
        Ok(())
    }

    fn finish(self, expected: Option<u32>) -> Result<()> {
        if self.pages == 0 || expected.is_some_and(|count| count != self.pages) {
            return Err(unsupported());
        }
        Ok(())
    }
}

fn check_dimensions(width: u32, height: u32) -> Result<()> {
    if (1..=19_200).contains(&width)
        && (1..=19_200).contains(&height)
        && u64::from(width) * u64::from(height) <= 16_000_000
    {
        Ok(())
    } else {
        Err(Error::Limit)
    }
}

fn invalid(_: impl std::fmt::Display) -> Error {
    unsupported()
}

fn tiff(bytes: &[u8], output: impl Write) -> Result<()> {
    let mut limits = tiff::decoder::Limits::default();
    limits.decoding_buffer_size = 64 * 1024 * 1024;
    limits.intermediate_buffer_size = 80 * 1024 * 1024;
    let mut decoder = Decoder::new(Cursor::new(bytes))
        .map_err(invalid)?
        .with_limits(limits);
    let mut packet = Packet::new(output, false)?;
    loop {
        let (w, h) = decoder.dimensions().map_err(invalid)?;
        check_dimensions(w, h)?;
        if decoder
            .find_tag(Tag::IccProfile)
            .map_err(invalid)?
            .is_some()
            || decoder.find_tag(Tag::SubIfd).map_err(invalid)?.is_some()
            || !matches!(
                decoder
                    .find_tag_unsigned::<u32>(Tag::NewSubfileType)
                    .map_err(invalid)?,
                None | Some(0 | 2)
            )
        {
            return Err(unsupported());
        }
        let orientation = match decoder
            .find_tag_unsigned::<u8>(Tag::Orientation)
            .map_err(invalid)?
        {
            None => Orientation::NoTransforms,
            Some(code) => Orientation::from_exif(code).ok_or_else(unsupported)?,
        };
        let kind = decoder.colortype().map_err(invalid)?;
        let DecodingResult::U8(pixels) = decoder.read_image().map_err(invalid)? else {
            return Err(unsupported());
        };
        let mut image = match kind {
            ColorType::Gray(8) => GrayImage::from_raw(w, h, pixels).map(DynamicImage::ImageLuma8),
            ColorType::RGB(8) => RgbImage::from_raw(w, h, pixels).map(DynamicImage::ImageRgb8),
            ColorType::RGBA(8)
                if decoder
                    .find_tag_unsigned_vec::<u8>(Tag::ExtraSamples)
                    .map_err(invalid)?
                    .as_deref()
                    == Some(&[2]) =>
            {
                RgbaImage::from_raw(w, h, pixels).map(DynamicImage::ImageRgba8)
            }
            _ => return Err(unsupported()),
        }
        .ok_or_else(unsupported)?;
        image.apply_orientation(orientation);
        packet.page(&image.into_rgba8())?;
        if !decoder.more_images() {
            break;
        }
        decoder.next_image().map_err(invalid)?;
    }
    packet.finish(None)
}
