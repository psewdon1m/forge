use std::{
    ffi::OsString,
    io::{self, Read},
};

use flate2::{Crc, Decompress, FlushDecompress, Status};
use serde::Serialize;
use sha2::{Digest, Sha256};

pub const ARGUMENT: &str = "--verify-privacy-png";
const PROFILE: &str = "forge.privacy.rgb8-png.v1";
pub(super) const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const MAX_BYTES: usize = 128 * 1024 * 1024;
const MAX_PIXELS: u64 = 20_000_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VerifiedPng {
    profile: &'static str,
    pub(super) width: u32,
    pub(super) height: u32,
    bytes: usize,
    sha256: String,
    pub(super) pixel_sha256: String,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn malformed() -> io::Error {
    invalid("OUTPUT_STRUCTURE_INVALID")
}

pub fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    let parse_dimension = |value: Option<OsString>| {
        value
            .and_then(|argument| argument.to_str()?.parse::<u32>().ok())
            .filter(|&dimension| dimension != 0)
            .ok_or_else(|| invalid("INVALID_PROFILE_DIMENSIONS"))
    };
    let width = parse_dimension(arguments.next())?;
    let height = parse_dimension(arguments.next())?;
    let pixel_sha256 = arguments
        .next()
        .and_then(|argument| argument.into_string().ok())
        .filter(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or_else(|| invalid("INVALID_EXPECTED_PIXEL_DIGEST"))?;
    if arguments.next().is_some() {
        return Err(invalid("INVALID_VERIFIER_ARGUMENTS"));
    }
    check_dimensions(width, height)?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let verified = verify(&bytes, width, height, &pixel_sha256)?;
    serde_json::to_writer(io::stdout().lock(), &verified).map_err(io::Error::other)
}

fn check_dimensions(width: u32, height: u32) -> io::Result<()> {
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_PIXELS {
        return Err(invalid("RESOURCE_BUDGET_EXCEEDED"));
    }
    Ok(())
}

pub(super) fn check_embedded(
    bytes: &[u8],
    width: u32,
    height: u32,
    pixels: &str,
) -> io::Result<()> {
    verify(bytes, width, height, pixels).map(|_| ())
}

fn verify(bytes: &[u8], width: u32, height: u32, expected_pixels: &str) -> io::Result<VerifiedPng> {
    check_dimensions(width, height)?;
    let result = read_profile(bytes, Some((width, height)))?;
    if result.pixel_sha256 != expected_pixels {
        return Err(invalid("OUTPUT_CONTENT_MISMATCH"));
    }
    Ok(result)
}

pub(super) fn read_profile(
    bytes: &[u8],
    expected_size: Option<(u32, u32)>,
) -> io::Result<VerifiedPng> {
    if bytes.len() > MAX_BYTES {
        return Err(invalid("RESOURCE_BUDGET_EXCEEDED"));
    }
    let mut remaining = bytes.strip_prefix(SIGNATURE).ok_or_else(malformed)?;
    let (kind, header) = read_chunk(&mut remaining)?;
    if kind != b"IHDR" || header.len() != 13 || header[8..] != [8, 2, 0, 0, 0] {
        return Err(malformed());
    }
    let checked_width = u32::from_be_bytes(header[..4].try_into().unwrap());
    let checked_height = u32::from_be_bytes(header[4..8].try_into().unwrap());
    if expected_size.is_some_and(|size| size != (checked_width, checked_height)) {
        return Err(invalid("OUTPUT_CONTENT_MISMATCH"));
    }
    let mut compressed = Vec::new();
    loop {
        let (kind, data) = read_chunk(&mut remaining)?;
        match kind {
            b"IDAT" => compressed.extend_from_slice(data),
            b"IEND" if data.is_empty() && remaining.is_empty() && !compressed.is_empty() => break,
            _ => return Err(malformed()),
        }
    }
    let pixel_sha256 = rgb_stream_digest(&compressed, checked_width, checked_height)?;
    Ok(VerifiedPng {
        profile: PROFILE,
        width: checked_width,
        height: checked_height,
        bytes: bytes.len(),
        sha256: format!("{:x}", Sha256::digest(bytes)),
        pixel_sha256,
    })
}

pub(super) fn rgb_stream_digest(compressed: &[u8], width: u32, height: u32) -> io::Result<String> {
    check_dimensions(width, height)?;
    let stride = width as usize * 3 + 1;
    let filtered_bytes = stride * height as usize;
    // One spare byte permits detection of excess decompressed output.
    let mut filtered = vec![0; filtered_bytes + 1];
    let mut decoder = Decompress::new(true);
    let status = decoder
        .decompress(compressed, &mut filtered, FlushDecompress::Finish)
        .map_err(|_| malformed())?;
    if status != Status::StreamEnd
        || decoder.total_in() != compressed.len() as u64
        || decoder.total_out() != filtered_bytes as u64
    {
        return Err(malformed());
    }
    restore_pixel_digest(&mut filtered[..filtered_bytes], stride)
}

pub(super) fn read_chunk<'a>(remaining: &mut &'a [u8]) -> io::Result<(&'a [u8; 4], &'a [u8])> {
    let bytes = *remaining;
    let header = bytes.get(..8).ok_or_else(malformed)?;
    let length = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
    let end = length.checked_add(8).ok_or_else(malformed)?;
    let crc_end = end.checked_add(4).ok_or_else(malformed)?;
    let chunk = bytes.get(..crc_end).ok_or_else(malformed)?;
    let kind = header[4..].try_into().unwrap();
    let mut crc = Crc::new();
    crc.update(&chunk[4..end]);
    if crc.sum().to_be_bytes() != chunk[end..] {
        return Err(malformed());
    }
    *remaining = &bytes[crc_end..];
    Ok((kind, &chunk[8..end]))
}

fn restore_pixel_digest(filtered: &mut [u8], stride: usize) -> io::Result<String> {
    let mut digest = Sha256::new();
    for start in (0..filtered.len()).step_by(stride) {
        let (decoded, rest) = filtered.split_at_mut(start);
        let above = (start >= stride).then(|| &decoded[start - stride + 1..start]);
        let (filter, row) = rest[..stride].split_first_mut().expect("nonempty scanline");
        if *filter > 4 {
            return Err(malformed());
        }
        if *filter != 0 {
            for index in 0..row.len() {
                let left = index.checked_sub(3);
                let a = left.map_or(0, |column| row[column]);
                let b = above.map_or(0, |previous| previous[index]);
                let c = above
                    .zip(left)
                    .map_or(0, |(previous, column)| previous[column]);
                let predicted = match *filter {
                    1 => a,
                    2 => b,
                    3 => ((u16::from(a) + u16::from(b)) / 2) as u8,
                    4 => paeth(a, b, c),
                    _ => unreachable!(),
                };
                row[index] = row[index].wrapping_add(predicted);
            }
        }
        digest.update(row);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn paeth(left: u8, above: u8, diagonal: u8) -> u8 {
    let [a, b, c] = [left, above, diagonal].map(i16::from);
    let estimate = a + b - c;
    let da = (estimate - a).abs();
    let db = (estimate - b).abs();
    let dc = (estimate - c).abs();
    if da <= db && da <= dc {
        left
    } else if db <= dc {
        above
    } else {
        diagonal
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use flate2::{Compression, write::ZlibEncoder};
    use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};

    use super::*;

    fn hash(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut result = Vec::new();
        result.extend_from_slice(&(data.len() as u32).to_be_bytes());
        result.extend_from_slice(kind);
        result.extend_from_slice(data);
        let mut crc = Crc::new();
        crc.update(&result[4..]);
        result.extend_from_slice(&crc.sum().to_be_bytes());
        result
    }

    fn zlib(data: &[u8]) -> Vec<u8> {
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(data).unwrap();
        enc.finish().unwrap()
    }

    fn png(compressed: &[u8]) -> Vec<u8> {
        let mut bytes = SIGNATURE.to_vec();
        bytes.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
        bytes.extend(chunk(b"IDAT", &compressed[..2]));
        bytes.extend(chunk(b"IDAT", &compressed[2..]));
        bytes.extend(chunk(b"IEND", &[]));
        bytes
    }

    #[test]
    fn verifies_an_independent_encoder_output_and_checks_pixel_identity() {
        let pixels = [17, 22, 11, 2, 190, 64, 55, 99, 12, 19, 65, 41];
        let mut encoded = Vec::new();
        PngEncoder::new(&mut encoded)
            .write_image(&pixels, 2, 2, ExtendedColorType::Rgb8)
            .unwrap();
        let proof = verify(&encoded, 2, 2, &hash(&pixels)).unwrap();
        assert_eq!(proof.sha256, hash(&encoded));
        assert!(verify(&encoded, 2, 2, &hash(&[0; 12])).is_err());
        assert!(verify(&encoded, 1, 4, &hash(&pixels)).is_err());
    }

    #[test]
    fn restores_every_filter_with_wrapping_and_unfiltered_neighbours() {
        let original = [40, 80, 120, 10, 20, 35, 200, 60, 50, 230, 149, 120];
        let digest = hash(&original);
        for row in [
            [0, 200, 60, 50, 230, 149, 120],
            [1, 200, 60, 50, 30, 89, 70],
            [2, 160, 236, 186, 220, 129, 85],
            [3, 180, 20, 246, 125, 109, 78],
            [4, 160, 236, 186, 30, 129, 85],
        ] {
            let mut filtered = vec![0, 40, 80, 120, 10, 20, 35];
            filtered.extend_from_slice(&row);
            assert_eq!(restore_pixel_digest(&mut filtered, 7).unwrap(), digest);
        }
    }

    #[test]
    fn rejects_ancillary_chunks_trailing_bytes_and_bad_crc() {
        let digest = hash(&[1, 2, 3]);
        let bytes = png(&zlib(&[0, 1, 2, 3]));
        assert!(verify(&bytes, 1, 1, &digest).is_ok());
        let mut ancillary = bytes.clone();
        ancillary.splice(33..33, chunk(b"tEXt", b"fixture\0metadata"));
        assert!(verify(&ancillary, 1, 1, &digest).is_err());
        let mut trailing = bytes.clone();
        trailing.push(0);
        assert!(verify(&trailing, 1, 1, &digest).is_err());
        let mut broken_crc = bytes;
        broken_crc[32] ^= 1;
        assert!(verify(&broken_crc, 1, 1, &digest).is_err());
    }

    #[test]
    fn zlib_must_consume_every_byte_and_finish_with_exact_scanline_size() {
        let digest = hash(&[1, 2, 3]);
        let mut trailing = zlib(&[0, 1, 2, 3]);
        let truncated = png(&trailing[..trailing.len() - 1]);
        assert!(verify(&truncated, 1, 1, &digest).is_err());
        trailing.push(0);
        assert!(verify(&png(&trailing), 1, 1, &digest).is_err());
        assert!(verify(&png(&zlib(&[0, 1, 2, 3, 4])), 1, 1, &digest).is_err());
        assert!(verify(&png(&zlib(&[5, 1, 2, 3])), 1, 1, &digest).is_err());
    }
}
