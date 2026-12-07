use std::{fs::File, io::Seek, process::Stdio, time::Duration};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::source_snapshot::SourceIdentity;
use crate::{
    AssetFormat, AssetRef, Error, Result,
    local_tool::{Scratch, run_raw},
};

pub(in crate::project) const POLICY_ID: &str = "privacy.strict-raster.v1";
pub(in crate::project) const POLICY_DIGEST: &str =
    "d822d4e39da38d33496eba08e05689ac77468743d819660a5239c12f24fbbcc6";
pub(in crate::project) const MAX_RASTER_BYTES: u64 = 128 * 1024 * 1024;
pub(in crate::project) const MAX_RELEASE_BYTES: u64 = 512 * 1024 * 1024;
const PROFILE_PNG: &str = "forge.privacy.rgb8-png.v1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PngVerdict {
    profile: String,
    width: u32,
    height: u32,
    sha256: String,
    pixel_sha256: String,
    bytes: u64,
}

pub(in crate::project) fn verify_png(
    file: &mut File,
    asset: &AssetRef,
    width: u32,
    height: u32,
    pixel_sha256: &str,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedRaster> {
    let unavailable = || {
        Error::Link(
            "PRIVACY_VERIFIER_UNAVAILABLE",
            "The independent raster verification could not finish",
        )
    };
    let executable = std::env::current_exe()?;
    let scratch = Scratch::empty("verification.bin")?;
    file.rewind()?;
    let payload = run_raw(
        &executable,
        &scratch.directory,
        &[
            "--verify-privacy-png",
            &width.to_string(),
            &height.to_string(),
            pixel_sha256,
        ],
        Stdio::from(file.try_clone()?),
        (Duration::from_secs(20), 8192),
        checkpoint,
    )?
    .ok_or_else(unavailable)?;
    file.rewind()?;
    let result: PngVerdict = serde_json::from_slice(&payload).map_err(|_| unavailable())?;
    if result.profile != PROFILE_PNG
        || result.width != width
        || result.height != height
        || result.pixel_sha256 != pixel_sha256
        || result.sha256 != asset.sha256
        || result.bytes != asset.bytes
    {
        return Err(rejected(
            "The independent raster verification did not match the output",
        ));
    }
    Ok(VerifiedRaster {
        approved_digest: pixel_sha256.to_owned(),
    })
}

pub(in crate::project) struct VerifiedRaster {
    approved_digest: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::project) struct Receipt {
    schema_version: u8,
    pub(super) target_id: Uuid,
    pub(super) batch_id: Uuid,
    version_id: Uuid,
    pub(super) source_version_id: Uuid,
    pub(super) source_digest: String,
    policy_id: String,
    policy_digest: String,
    output_digest: String,
    output_bytes: u64,
    format: AssetFormat,
    profile: String,
    approved_digest: String,
    execution: String,
    coverage: String,
    verification: String,
}

impl Receipt {
    pub(super) fn version_id(&self) -> Uuid {
        self.version_id
    }

    pub(in crate::project) fn verified_png(
        target_id: Uuid,
        batch_id: Uuid,
        source: SourceIdentity,
        asset: &AssetRef,
        proof: VerifiedRaster,
    ) -> Self {
        Self {
            schema_version: 1,
            target_id,
            batch_id,
            version_id: asset.version_id,
            source_version_id: source.version_id,
            source_digest: source.sha256,
            policy_id: POLICY_ID.into(),
            policy_digest: POLICY_DIGEST.into(),
            output_digest: asset.sha256.clone(),
            output_bytes: asset.bytes,
            format: asset.format,
            profile: PROFILE_PNG.into(),
            approved_digest: proof.approved_digest,
            execution: "Completed".into(),
            coverage: "Complete".into(),
            verification: "Passed".into(),
        }
    }

    fn matches(&self, asset: &AssetRef) -> bool {
        self.schema_version == 1
            && self.version_id == asset.version_id
            && self.policy_id == POLICY_ID
            && self.policy_digest == POLICY_DIGEST
            && self.output_digest == asset.sha256
            && self.output_bytes == asset.bytes
            && asset.format == self.format
            && self.format == AssetFormat::Png
            && self.profile == PROFILE_PNG
            && self.execution == "Completed"
            && self.coverage == "Complete"
            && self.verification == "Passed"
            && self.approved_digest.len() == 64
            && self.source_digest.len() == 64
    }
}

pub(in crate::project) fn replace_batch(
    connection: &Connection,
    target: Uuid,
    receipts: &[Receipt],
) -> Result<()> {
    let transaction = connection.unchecked_transaction()?;
    transaction.execute(
        "DELETE FROM privacy_receipts WHERE target_id = ?1",
        [target.to_string()],
    )?;
    for receipt in receipts {
        transaction.execute(
            "INSERT INTO privacy_receipts (version_id, target_id, batch_id, output_digest, policy_digest, receipt)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![receipt.version_id.to_string(), target.to_string(), receipt.batch_id.to_string(),
                receipt.output_digest, receipt.policy_digest, serde_json::to_vec(receipt)?],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

pub(super) fn for_asset(connection: &Connection, asset: &AssetRef) -> Result<Receipt> {
    let bytes: Option<Vec<u8>> = connection.query_row(
        "SELECT receipt FROM privacy_receipts WHERE version_id = ?1 AND output_digest = ?2 AND policy_digest = ?3",
        params![asset.version_id.to_string(), asset.sha256, POLICY_DIGEST], |row| row.get(0),
    ).optional()?;
    let receipt = bytes
        .as_deref()
        .and_then(|bytes| serde_json::from_slice::<Receipt>(bytes).ok())
        .filter(|receipt| receipt.matches(asset))
        .ok_or_else(|| {
            rejected("A current, complete verification receipt is required for every file")
        })?;
    Ok(receipt)
}

pub(in crate::project) fn rejected(message: &'static str) -> Error {
    Error::Link("RELEASE_GATE_REJECTED", message)
}
