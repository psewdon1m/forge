use std::{
    fs::File as StdFile,
    io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom},
    time::Duration,
};

use cap_std::fs::File;
use image::DynamicImage;
use serde::de::IgnoredAny;

use crate::{
    Error, Result,
    local_tool::{Scratch, executable, run_raw},
};

use super::{AssetFormat, MAX_PIXELS, decode_image};

pub(crate) const FBX_BINARY: &[u8] = b"Kaydara FBX Binary  \0\x1a\0";

pub(crate) fn is_fbx_header(header: &[u8]) -> bool {
    header.starts_with(FBX_BINARY)
        || header
            .windows(b"FBXHeaderExtension:".len())
            .any(|part| part == b"FBXHeaderExtension:")
}

pub(crate) fn usd_layer(header: &[u8]) -> Option<&'static str> {
    if header.starts_with(b"#usda") {
        Some("USDA")
    } else if header.starts_with(b"PXR-USDC") {
        Some("USDC")
    } else {
        None
    }
}

pub(super) fn validate(file: &mut File, format: AssetFormat) -> Result<()> {
    use AssetFormat::*;
    let mut header = Vec::new();
    (&mut *file).take(4096).read_to_end(&mut header)?;
    let valid = match format {
        Heic => has_brand(
            &header,
            &[
                b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs", b"mif1",
                b"msf1",
            ],
        ),
        Avif => has_brand(&header, &[b"avif", b"avis"]),
        Psd | Psb => return photoshop_dimensions(&header, format).map(|_| ()),
        Mp3 => header.starts_with(b"ID3") || frame_sync(&header, 0xe6, 0xe2),
        Flac => header.starts_with(b"fLaC") || id3_payload(file, &header)?.starts_with(b"fLaC"),
        Aac => header.starts_with(b"ADIF") || frame_sync(&header, 0xf6, 0xf0),
        M4a => header.get(4..8) == Some(b"ftyp") && header.len() >= 16,
        Odt => {
            file.rewind()?;
            return odt(file);
        }
        Zip => [b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"]
            .iter()
            .any(|magic| header.starts_with(*magic)),
        SevenZip => header.starts_with(b"7z\xbc\xaf\x27\x1c"),
        Rar => {
            header.starts_with(b"Rar!\x1a\x07\x00") || header.starts_with(b"Rar!\x1a\x07\x01\x00")
        }
        Json => {
            file.rewind()?;
            let mut reader = BufReader::new(file);
            if reader.fill_buf()?.starts_with(b"\xef\xbb\xbf") {
                reader.consume(3);
            }
            return serde_json::from_reader::<_, IgnoredAny>(reader)
                .map(|_| ())
                .map_err(|_| Error::Invalid("Invalid JSON document"));
        }
        Exe | Dll => portable_executable(file, &header)?,
        Ttf => header.starts_with(b"\0\x01\0\0") || header.starts_with(b"true"),
        Otf => header.starts_with(b"OTTO"),
        Ttc => header.starts_with(b"ttcf"),
        Woff => header.starts_with(b"wOFF"),
        Woff2 => header.starts_with(b"wOF2"),
        Obj => {
            !header.contains(&0)
                && std::str::from_utf8(&header)
                    .err()
                    .is_none_or(|error| error.error_len().is_none())
                && header.split(|byte| *byte == b'\n').any(|line| {
                    let line = line.trim_ascii_start();
                    [b"v ".as_slice(), b"v\t", b"o ", b"g ", b"mtllib "]
                        .iter()
                        .any(|token| line.starts_with(token))
                })
        }
        Fbx => is_fbx_header(&header),
        Gltf => {
            file.rewind()?;
            return serde_json::from_reader::<_, GltfHeader>(BufReader::new(file))
                .ok()
                .filter(|document| document.asset.version == "2.0")
                .map(|_| ())
                .ok_or(Error::Invalid("Expected a glTF 2.0 document"));
        }
        Glb => {
            header.starts_with(b"glTF\x02\0\0\0")
                && header
                    .get(8..12)
                    .and_then(|value| value.try_into().ok())
                    .map(u32::from_le_bytes)
                    .is_some_and(|size| {
                        u64::from(size) == file.metadata().map_or(0, |value| value.len())
                    })
        }
        Usd => usd_layer(&header).is_some() || header.starts_with(b"PK\x03\x04"),
        Abc => header.starts_with(b"Ogawa") || header.starts_with(b"\x89HDF\r\n\x1a\n"),
        Step => header.trim_ascii_start().starts_with(b"ISO-10303-21;"),
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(Error::Invalid("File data does not match the extension"))
    }
}

#[derive(serde::Deserialize)]
struct GltfHeader {
    asset: GltfVersion,
}

#[derive(serde::Deserialize)]
struct GltfVersion {
    version: String,
}

fn has_brand(header: &[u8], brands: &[&[u8; 4]]) -> bool {
    let Some(size) = header
        .get(..4)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u32::from_be_bytes)
    else {
        return false;
    };
    header.get(4..8) == Some(b"ftyp")
        && header.get(8..size as usize).is_some_and(|data| {
            data.len() >= 8
                && data.chunks_exact(4).enumerate().any(|(index, brand)| {
                    index != 1 && brands.iter().any(|candidate| *candidate == brand)
                })
        })
}

fn frame_sync(header: &[u8], mask: u8, bits: u8) -> bool {
    header
        .get(..2)
        .is_some_and(|frame| frame[0] == 0xff && frame[1] & mask == bits)
}

fn id3_payload(file: &mut File, header: &[u8]) -> Result<[u8; 4]> {
    let mut magic = [0; 4];
    if let Some(size) = header.strip_prefix(b"ID3").and_then(|tag| tag.get(3..7))
        && size.iter().all(|byte| *byte < 128)
    {
        let bytes = size
            .iter()
            .fold(0u64, |sum, byte| (sum << 7) | u64::from(*byte));
        let footer = if header[5] & 0x10 != 0 { 10 } else { 0 };
        file.seek(SeekFrom::Start(10 + bytes + footer))?;
        let _ = file.read_exact(&mut magic);
    }
    Ok(magic)
}

fn odt(file: &mut File) -> Result<()> {
    let invalid = || Error::Invalid("Invalid OpenDocument text package");
    let mut zip = zip::ZipArchive::new(file).map_err(|_| invalid())?;
    if zip.index_for_name("content.xml").is_none() {
        return Err(invalid());
    }
    let mut mime = Vec::new();
    zip.by_name("mimetype")
        .map_err(|_| invalid())?
        .take(128)
        .read_to_end(&mut mime)?;
    if mime == b"application/vnd.oasis.opendocument.text" {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn portable_executable(file: &mut File, header: &[u8]) -> Result<bool> {
    if !header.starts_with(b"MZ") || header.len() < 64 {
        return Ok(false);
    }
    let offset = u64::from(u32::from_le_bytes(
        header[60..64].try_into().expect("PE offset"),
    ));
    if offset < 64 || offset + 24 > file.metadata()?.len() {
        return Ok(false);
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut signature = [0; 4];
    file.read_exact(&mut signature)?;
    Ok(&signature == b"PE\0\0")
}

pub(super) fn photoshop_dimensions(header: &[u8], format: AssetFormat) -> Result<(u32, u32)> {
    let version = if format == AssetFormat::Psb { 2 } else { 1 };
    if header.len() < 26 || !header.starts_with(b"8BPS\0") || header[5] != version {
        return Err(Error::Invalid("Invalid Photoshop image header"));
    }
    let height = u32::from_be_bytes(header[14..18].try_into().expect("Photoshop image height"));
    let width = u32::from_be_bytes(header[18..22].try_into().expect("Photoshop image width"));
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(Error::Invalid("Image exceeds the 40 megapixel limit"));
    }
    Ok((width, height))
}

pub(super) fn decode(bytes: &[u8], format: AssetFormat, edge: u32) -> Result<DynamicImage> {
    decode_picture(bytes, format, edge, false, &mut || Ok(()))
}

pub(super) fn decode_privacy_heif(
    bytes: &[u8],
    format: AssetFormat,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<DynamicImage> {
    decode_picture(bytes, format, 19_200, true, checkpoint)
}

fn decode_picture(
    bytes: &[u8],
    format: AssetFormat,
    edge: u32,
    strict: bool,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<DynamicImage> {
    let program = executable("FORGE_MEDIA_FFMPEG", "ffmpeg").ok_or(Error::Invalid(
        "FFmpeg is required to preview HEIC, AVIF and PSD images",
    ))?;
    let input_format = if format == AssetFormat::Psd {
        "psd_pipe"
    } else {
        "mov"
    };
    let scale =
        format!("scale=w='min(iw,{edge})':h='min(ih,{edge})':force_original_aspect_ratio=decrease");
    let filter = if strict {
        format!("format=pix_fmts=yuv420p|yuvj420p,{scale},format=rgba")
    } else {
        scale
    };
    let scratch = Scratch::new(format.suffix(), bytes)?;
    let mut args = vec![
        "-hide_banner",
        "-v",
        "error",
        "-nostdin",
        "-max_alloc",
        "134217728",
        "-filter_threads",
        "1",
        "-protocol_whitelist",
        "fd,pipe",
        "-f",
        input_format,
        "-threads",
        "2",
        "-max_pixels",
        "40000000",
    ];
    if strict {
        args.extend([
            "-xerror",
            "-noauto_conversion_filters",
            "-err_detect",
            "explode",
            "-noautorotate",
        ]);
    }
    args.extend(["-i", "fd:"]);
    if strict {
        args.extend(["-map", "0:v:0"]);
    }
    args.extend([
        "-frames:v",
        "1",
        "-vf",
        &filter,
        "-threads",
        "1",
        "-pix_fmt",
        "rgba",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1",
    ]);
    let png = run_raw(
        &program,
        &scratch.directory,
        &args,
        StdFile::open(&scratch.file)?.into(),
        (
            Duration::from_secs(12),
            if strict { 64 } else { 32 } * 1024 * 1024,
        ),
        checkpoint,
    )?
    .ok_or(Error::Invalid("The HEIC or PSD image could not be decoded"))?;
    decode_image(Cursor::new(png), AssetFormat::Png)
}
