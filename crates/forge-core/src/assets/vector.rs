use std::{
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    process::Stdio,
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use cap_std::fs::File;
use flate2::read::MultiGzDecoder;
use quick_xml::{Reader, events::Event};

use super::{AssetFormat, AssetPreview, decode_image, encode_image_thumbnail};
use crate::{
    Error, Result,
    local_tool::{Scratch, executable, run_raw},
};

const SVG_LIMIT: u64 = 8 * 1024 * 1024;
const DOCUMENT_LIMIT: u64 = 24 * 1024 * 1024;
const EPS_MAGIC: &[u8] = b"\xc5\xd0\xd3\xc6";

pub(crate) fn preview_limit(format: AssetFormat) -> u64 {
    if matches!(format, AssetFormat::Svg | AssetFormat::Svgz) {
        SVG_LIMIT
    } else {
        DOCUMENT_LIMIT
    }
}

pub(super) fn validate(file: &mut File, format: AssetFormat) -> Result<()> {
    match format {
        AssetFormat::Svg => svg_root(BufReader::new(file.take(1024 * 1024))),
        AssetFormat::Svgz => svg_root(BufReader::new(svgz(file)?.as_slice())),
        AssetFormat::Eps => {
            let mut header = [0; 30];
            file.read_exact(&mut header).map_err(|_| invalid_eps())?;
            let length = file.metadata()?.len();
            if header.starts_with(EPS_MAGIC) {
                let (offset, bytes) = eps_region(&header, 4, length).ok_or_else(invalid_eps)?;
                file.seek(SeekFrom::Start(offset as u64))?;
                let mut prefix = Vec::new();
                file.take(bytes.min(256) as u64).read_to_end(&mut prefix)?;
                return eps_header(&prefix).then_some(()).ok_or_else(invalid_eps);
            }
            file.rewind()?;
            let mut prefix = Vec::new();
            file.take(256).read_to_end(&mut prefix)?;
            eps_header(&prefix).then_some(()).ok_or_else(invalid_eps)
        }
        _ => Err(Error::Invalid("Choose a supported vector format")),
    }
}

fn svg_root(input: impl BufRead) -> Result<()> {
    let invalid = || Error::Invalid("Invalid SVG document");
    let mut reader = Reader::from_reader(input);
    let mut bytes = Vec::new();
    loop {
        match reader.read_event_into(&mut bytes).map_err(|_| invalid())? {
            Event::Start(element) | Event::Empty(element)
                if element.local_name().as_ref() == "svg" =>
            {
                return Ok(());
            }
            Event::Decl(_) | Event::PI(_) | Event::Comment(_) | Event::DocType(_) => {}
            Event::Text(text) if text.as_ref().trim_ascii().is_empty() => {}
            _ => return Err(invalid()),
        }
        bytes.clear();
    }
}

pub(crate) fn svgz(input: impl Read) -> Result<Vec<u8>> {
    let mut svg = Vec::new();
    MultiGzDecoder::new(input)
        .take(SVG_LIMIT + 1)
        .read_to_end(&mut svg)
        .map_err(|_| Error::Invalid("Invalid SVGZ compression"))?;
    if svg.len() as u64 > SVG_LIMIT {
        return Err(Error::Invalid("The decompressed SVG exceeds 8 MiB"));
    }
    Ok(svg)
}

fn invalid_eps() -> Error {
    Error::Invalid("Invalid Encapsulated PostScript file")
}

pub(crate) fn eps_header(bytes: &[u8]) -> bool {
    let first = bytes
        .split(|b| matches!(b, b'\r' | b'\n'))
        .next()
        .unwrap_or_default();
    first.starts_with(b"%!PS-Adobe-") && first.windows(5).any(|part| part == b"EPSF-")
}

fn eps_region(header: &[u8], at: usize, length: u64) -> Option<(usize, usize)> {
    let offset = u32::from_le_bytes(header.get(at..at + 4)?.try_into().ok()?) as usize;
    let bytes = u32::from_le_bytes(header.get(at + 4..at + 8)?.try_into().ok()?) as usize;
    (offset >= 30 && bytes > 0 && (offset.checked_add(bytes)? as u64) <= length)
        .then_some((offset, bytes))
}

fn postscript(bytes: &[u8]) -> Option<&[u8]> {
    if !bytes.starts_with(EPS_MAGIC) {
        return eps_header(bytes).then_some(bytes);
    }
    let (offset, length) = eps_region(bytes, 4, bytes.len() as u64)?;
    let stream = bytes.get(offset..offset + length)?;
    eps_header(stream).then_some(stream)
}

pub(crate) fn eps_bounds(bytes: &[u8]) -> Option<[f64; 4]> {
    let text = postscript(bytes)?;
    for prefix in [b"%%HiResBoundingBox:".as_slice(), b"%%BoundingBox:"] {
        for line in text.split(|b| matches!(b, b'\r' | b'\n')) {
            let Some(raw) = line
                .strip_prefix(prefix)
                .and_then(|raw| std::str::from_utf8(raw).ok())
            else {
                continue;
            };
            let mut coordinates = raw
                .split_whitespace()
                .filter_map(|part| part.parse::<f64>().ok());
            if let (Some(x), Some(y), Some(right), Some(top), None) = (
                coordinates.next(),
                coordinates.next(),
                coordinates.next(),
                coordinates.next(),
                coordinates.next(),
            ) && [x, y, right, top]
                .iter()
                .all(|n| n.is_finite() && n.abs() <= 1_000_000.)
                && right > x
                && top > y
            {
                return Some([x, y, right, top]);
            }
        }
    }
    None
}

fn eps_preview(bytes: &[u8], edge: u32) -> Result<AssetPreview> {
    let edge = edge.clamp(16, 1536);
    if bytes.starts_with(EPS_MAGIC)
        && let Some((start, length)) = eps_region(bytes, 20, bytes.len() as u64)
        && let Ok(image) = decode_image(
            std::io::Cursor::new(&bytes[start..start + length]),
            AssetFormat::Tiff,
        )
    {
        return encode_image_thumbnail(image, edge);
    }
    let Some(program) = (if cfg!(windows) {
        executable("FORGE_VECTOR_GHOSTSCRIPT", "gswin64c")
    } else {
        executable("FORGE_VECTOR_GHOSTSCRIPT", "gs")
    }) else {
        return Ok(AssetPreview::Document);
    };
    let Some([x, y, right, top]) = eps_bounds(bytes) else {
        return Ok(AssetPreview::Document);
    };
    let resolution = format!(
        "-r{:.5}",
        (72.0 * f64::from(edge) / (right - x).max(top - y)).min(600.0)
    );
    let scratch = Scratch::new("artwork.eps", postscript(bytes).ok_or_else(invalid_eps)?)?;
    let args = [
        "-q",
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-dEPSCrop",
        "-dFirstPage=1",
        "-dLastPage=1",
        "-sDEVICE=pngalpha",
        "-sstdout=%stderr",
        "-sOutputFile=%stdout",
        &resolution,
        "-f",
        "input.eps",
    ];
    let png = run_raw(
        &program,
        &scratch.directory,
        &args,
        Stdio::null(),
        (Duration::from_secs(8), 4 * 1024 * 1024),
        &mut || Ok(()),
    )?;
    Ok(png
        .filter(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
        .map_or(AssetPreview::Document, |png| AssetPreview::Image { png }))
}

pub(crate) fn preview(format: AssetFormat, bytes: Vec<u8>, edge: u32) -> Result<AssetPreview> {
    Ok(match format {
        AssetFormat::Svg => AssetPreview::Svg {
            base64: STANDARD.encode(bytes),
        },
        AssetFormat::Svgz => AssetPreview::Svg {
            base64: STANDARD.encode(svgz(bytes.as_slice())?),
        },
        AssetFormat::Pdf | AssetFormat::Ai => AssetPreview::Pdf {
            base64: STANDARD.encode(bytes),
        },
        AssetFormat::Eps => return eps_preview(&bytes, edge),
        _ => AssetPreview::Document,
    })
}
