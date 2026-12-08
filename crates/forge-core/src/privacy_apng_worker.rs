use std::{
    ffi::OsString,
    io::{self, Read},
};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::privacy_png_worker::{check_rgb_stream, read_chunk};

pub(super) const ARGUMENT: &str = "--verify-privacy-apng";
const PROFILE: &str = "forge.privacy.rgb8-apng.v1";
const MAX_BYTES: usize = 128 * 1024 * 1024;
const MAX_PLAN: usize = 32 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    width: u32,
    height: u32,
    plays: u32,
    poster_sha256: Option<String>,
    frames: Vec<Frame>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Frame {
    delay: [u16; 2],
    pixel_sha256: String,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "INVALID_VERIFIED_APNG")
}

pub(super) fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    if arguments.next().is_some() {
        return Err(invalid());
    }
    let mut input = io::stdin().lock();
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header) as usize;
    if !(1..=MAX_PLAN).contains(&len) {
        return Err(invalid());
    }
    let mut plan = vec![0; len];
    input.read_exact(&mut plan)?;
    let mut bytes = Vec::new();
    input.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    let expected: Plan = serde_json::from_slice(&plan).map_err(|_| invalid())?;
    verify(&bytes, &expected)?;
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({ "profile": PROFILE,
        "bytes": bytes.len(), "sha256": format!("{:x}", Sha256::digest(&bytes)),
        "approvedDigest": format!("{:x}", Sha256::digest(&plan)) }),
    )
    .map_err(io::Error::other)
}

fn integer(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes.try_into().unwrap())
}

struct Reader<'a> {
    remaining: &'a [u8],
    next_seq: u32,
}

impl<'a> Reader<'a> {
    fn take(&mut self, kind: &[u8; 4]) -> io::Result<&'a [u8]> {
        let (actual, data) = read_chunk(&mut self.remaining)?;
        if actual == kind {
            Ok(data)
        } else {
            Err(invalid())
        }
    }

    fn sequence(&mut self, bytes: &'a [u8]) -> io::Result<&'a [u8]> {
        let (sequence, data) = bytes.split_at_checked(4).ok_or_else(invalid)?;
        if integer(sequence) != self.next_seq {
            return Err(invalid());
        }
        self.next_seq += 1;
        Ok(data)
    }

    fn control(&mut self, plan: &Plan, frame: &Frame) -> io::Result<()> {
        let controlled = self.take(b"fcTL")?;
        let data = self.sequence(controlled)?;
        if data.len() != 22
            || integer(&data[..4]) != plan.width
            || integer(&data[4..8]) != plan.height
            || data[8..16] != [0; 8]
            || data[16..18] != frame.delay[0].to_be_bytes()
            || data[18..20] != frame.delay[1].to_be_bytes()
            || frame.delay[1] == 0
            || data[20..22] != [0; 2]
        {
            return Err(invalid());
        }
        Ok(())
    }

    fn image(&mut self, kind: &[u8; 4], plan: &Plan, pixels: &str) -> io::Result<()> {
        let mut compressed = Vec::new();
        while self.remaining.get(4..8) == Some(kind) {
            let chunk = self.take(kind)?;
            let data = if kind == b"fdAT" {
                self.sequence(chunk)?
            } else {
                chunk
            };
            if data.is_empty() {
                return Err(invalid());
            }
            compressed.extend_from_slice(data);
        }
        if compressed.is_empty() {
            return Err(invalid());
        }
        check_rgb_stream(&compressed, plan.width, plan.height, pixels).map(|_| ())
    }
}

fn verify(bytes: &[u8], expected: &Plan) -> io::Result<()> {
    let frames = expected.frames.len();
    let states = frames + usize::from(expected.poster_sha256.is_some());
    let (width, height) = (expected.width, expected.height);
    let pixels = u64::from(width) * u64::from(height);
    if frames == 0
        || states > 128
        || !(1..=19_200).contains(&width)
        || !(1..=19_200).contains(&height)
        || pixels > 16_000_000
        || pixels * 3 * states as u64 > MAX_BYTES as u64
    {
        return Err(invalid());
    }
    let mut reader = Reader {
        remaining: bytes
            .strip_prefix(b"\x89PNG\r\n\x1a\n")
            .ok_or_else(invalid)?,
        next_seq: 0,
    };
    let header = reader.take(b"IHDR")?;
    if header.len() != 13
        || header[8..] != [8, 2, 0, 0, 0]
        || (integer(&header[..4]), integer(&header[4..8])) != (width, height)
    {
        return Err(invalid());
    }
    let control = reader.take(b"acTL")?;
    if control.len() != 8
        || integer(&control[..4]) as usize != frames
        || integer(&control[4..]) != expected.plays
    {
        return Err(invalid());
    }
    if let Some(poster) = &expected.poster_sha256 {
        reader.image(b"IDAT", expected, poster)?;
    }
    for (index, frame) in expected.frames.iter().enumerate() {
        reader.control(expected, frame)?;
        let kind = if index == 0 && expected.poster_sha256.is_none() {
            b"IDAT"
        } else {
            b"fdAT"
        };
        reader.image(kind, expected, &frame.pixel_sha256)?;
    }
    if !reader.take(b"IEND")?.is_empty() || !reader.remaining.is_empty() {
        return Err(invalid());
    }
    Ok(())
}
