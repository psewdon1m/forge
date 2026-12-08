mod input;
mod output;

use std::io;

use serde::{Deserialize, Serialize};

use super::super::digest;
use crate::{AssetFormat, Error, Result};

pub(in crate::project) use input::{Member, SourceArchive, read_source};
pub(in crate::project) use output::assemble;

pub(in crate::project) const MAX_SOURCE: u64 = 64 * 1024 * 1024;
pub(in crate::project) const MAX_OUTPUT: u64 = 128 * 1024 * 1024;
pub(in crate::project) const MAX_PLAN: u64 = 128 * 1024;
pub(in crate::project) const PROFILE: &str = "forge.privacy.verified-zip.v1";
const MAX_ENTRIES: usize = 256;
const MAX_DEPTH: usize = 4;

const LOCAL: &[u8] = b"PK\x03\x04";
const CENTRAL: &[u8] = b"PK\x01\x02";
const END: &[u8] = b"PK\x05\x06";
const DESCRIPTOR: &[u8] = b"PK\x07\x08";

fn invalid() -> Error {
    Error::Link(
        "CLEAN_ZIP_STRUCTURE",
        "The ZIP has an unsupported or ambiguous directory structure",
    )
}

fn checksum(bytes: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(bytes);
    crc.sum()
}

fn word(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}

fn integer(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

pub(in crate::project) struct VerifiedChild {
    pub format: AssetFormat,
    pub bytes: Vec<u8>,
    pub members: Option<Manifest>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    format: AssetFormat,
    sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    members: Option<Manifest>,
}

#[derive(Serialize, Deserialize)]
#[serde(transparent)]
pub(in crate::project) struct Manifest(Vec<Record>);

impl Manifest {
    pub(in crate::project) fn plan(&self) -> Result<Vec<u8>> {
        let plan = serde_json::to_vec(self)?;
        if plan.len() as u64 > MAX_PLAN {
            return Err(Error::Limit);
        }
        Ok(plan)
    }
}

fn allowed(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Png
            | AssetFormat::Pdf
            | AssetFormat::Glb
            | AssetFormat::Wav
            | AssetFormat::Mkv
            | AssetFormat::Zip
    )
}

fn name(index: usize, format: AssetFormat) -> String {
    format!("file-{:04}.{}", index + 1, format.suffix())
}

#[doc(hidden)]
pub fn verify(bytes: &[u8], expected: &[u8]) -> io::Result<serde_json::Value> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "INVALID_VERIFIED_ZIP");
    if bytes.len() as u64 > MAX_OUTPUT || expected.len() as u64 > MAX_PLAN {
        return Err(invalid());
    }
    let plan = serde_json::from_slice::<Manifest>(expected).map_err(|_| invalid())?;
    let mut remaining = MAX_ENTRIES;
    output::verify(bytes, &plan, 0, &mut remaining).map_err(|_| invalid())?;
    Ok(
        serde_json::json!({ "profile": PROFILE, "sha256": digest(bytes), "bytes": bytes.len(), "approvedDigest": digest(expected) }),
    )
}
