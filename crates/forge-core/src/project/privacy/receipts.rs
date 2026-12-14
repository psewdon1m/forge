use std::{
    fs::{File, OpenOptions},
    io::{Seek, Write},
    process::Stdio,
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::super::digest;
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
const PROFILE_PDF: &str = "forge.privacy.rgb8-image-pdf.v1";
const PROFILE_GLB: &str = "forge.privacy.static-glb-rgb8.v1";
pub(in crate::project) const ANIMATION_POLICY_ID: &str = "privacy.strict-animation.v1";
const ANIMATION_POLICY_DIGEST: &str =
    "c78646500d0003640bdc8ee8f52d93b6a696aa5244ca80dfb3766dc48d06c662";
const SCENE_POLICY_ID: &str = "privacy.strict-scene.v1";
// SHA-256 of the producer policy ID and the artifact profile, each followed by LF.
const SCENE_POLICY_DIGEST: &str =
    "45878f751b3fb43915f989f9622d3e70615f8a33c6f1874444def1752e63651e";
const AV_POLICY_ID: &str = "privacy.strict-av.v1";
const AV_POLICY_DIGEST: &str = "9f46fae7e7476c0880b8b28bf8754f099e53d1f2fd92e377f672a721ff004d15";
const ZIP_POLICY_ID: &str = "privacy.strict-zip.v1";
const ZIP_POLICY_DIGEST: &str = "71636c1c592213bc33d68f01d2072c3c129687cea7a61d6ba3f1f6c0acb7ebe1";
pub(in crate::project) const MAX_PDF_PLAN_BYTES: u64 = 32 * 1024;

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::project) struct PagePixels {
    pub width: u32,
    pub height: u32,
    pub width_mpt: u32,
    pub height_mpt: u32,
    pub pixel_sha256: String,
}

fn unavailable() -> Error {
    Error::Link(
        "PRIVACY_VERIFIER_UNAVAILABLE",
        "The independent artifact verification could not finish",
    )
}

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
) -> Result<VerifiedArtifact> {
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
    Ok(VerifiedArtifact {
        profile: PROFILE_PNG,
        approved_digest: pixel_sha256.to_owned(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PdfVerdict {
    profile: String,
    pages: serde_json::Value,
    sha256: String,
    bytes: u64,
}

pub(in crate::project) fn verify_pdf(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    if plan.len() as u64 > MAX_PDF_PLAN_BYTES || bytes.len() as u64 > MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    let expected: serde_json::Value = serde_json::from_slice(plan).map_err(|_| unavailable())?;
    let executable = std::env::current_exe()?;
    let scratch = Scratch::empty("verification.bin")?;
    let mut input = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&scratch.file)?;
    input.write_all(&(plan.len() as u32).to_be_bytes())?;
    input.write_all(plan)?;
    input.write_all(bytes)?;
    input.rewind()?;
    let payload = run_raw(
        &executable,
        &scratch.directory,
        &["--verify-privacy-pdf"],
        Stdio::from(input),
        (Duration::from_secs(25), MAX_PDF_PLAN_BYTES + 1024),
        checkpoint,
    )?
    .ok_or_else(unavailable)?;
    let result: PdfVerdict = serde_json::from_slice(&payload).map_err(|_| unavailable())?;
    if result.profile != PROFILE_PDF
        || result.pages != expected
        || result.sha256 != asset.sha256
        || result.bytes != asset.bytes
    {
        return Err(rejected(
            "The independent PDF verification did not match the output",
        ));
    }
    Ok(VerifiedArtifact {
        profile: PROFILE_PDF,
        approved_digest: digest(plan),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArtifactVerdict {
    profile: String,
    sha256: String,
    bytes: u64,
    approved_digest: String,
}

pub(in crate::project) fn verify_glb(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    if plan.len() as u64 > super::scene::MAX_PLAN || bytes.len() as u64 > MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    verify_framed(
        bytes,
        plan,
        asset,
        PROFILE_GLB,
        (&["--verify-privacy-glb"], 30),
        checkpoint,
    )
}

pub(in crate::project) fn verify_av(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    if plan.len() as u64 > super::av::MAX_PLAN || bytes.len() as u64 > super::av::MAX_BYTES {
        return Err(Error::Limit);
    }
    if asset.format == AssetFormat::Mkv {
        let ffmpeg = crate::local_tool::executable("FORGE_MEDIA_FFMPEG", "ffmpeg")
            .ok_or_else(unavailable)?;
        let ffmpeg = ffmpeg.to_str().ok_or_else(unavailable)?;
        return verify_framed(
            bytes,
            plan,
            asset,
            super::av::VIDEO_PROFILE,
            (&["--verify-privacy-av", ffmpeg], 260),
            checkpoint,
        );
    }
    verify_framed(
        bytes,
        plan,
        asset,
        super::av::WAVE_PROFILE,
        (&["--verify-privacy-av"], 30),
        checkpoint,
    )
}

pub(in crate::project) fn verify_zip(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    if plan.len() as u64 > super::archive::MAX_PLAN
        || bytes.len() as u64 > super::archive::MAX_OUTPUT
    {
        return Err(Error::Limit);
    }
    verify_framed(
        bytes,
        plan,
        asset,
        super::archive::PROFILE,
        (&["--verify-privacy-zip"], 30),
        checkpoint,
    )
}

pub(in crate::project) fn verify_apng(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    if plan.len() as u64 > super::animation::MAX_PLAN || bytes.len() as u64 > MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    verify_framed(
        bytes,
        plan,
        asset,
        super::animation::PROFILE,
        (&["--verify-privacy-apng"], 30),
        checkpoint,
    )
}

fn verify_framed(
    bytes: &[u8],
    plan: &[u8],
    asset: &AssetRef,
    profile: &'static str,
    command: (&[&str], u64),
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<VerifiedArtifact> {
    let executable = std::env::current_exe()?;
    let scratch = Scratch::empty("verification.bin")?;
    let mut input = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&scratch.file)?;
    input.write_all(&(plan.len() as u32).to_be_bytes())?;
    input.write_all(plan)?;
    input.write_all(bytes)?;
    input.rewind()?;
    let payload = run_raw(
        &executable,
        &scratch.directory,
        command.0,
        Stdio::from(input),
        (Duration::from_secs(command.1), 8192),
        checkpoint,
    )?
    .ok_or_else(unavailable)?;
    let result: ArtifactVerdict = serde_json::from_slice(&payload).map_err(|_| unavailable())?;
    let approved_digest = digest(plan);
    if result.profile != profile
        || result.sha256 != asset.sha256
        || result.bytes != asset.bytes
        || result.approved_digest != approved_digest
    {
        return Err(rejected(
            "The independent artifact verification did not match the output",
        ));
    }
    Ok(VerifiedArtifact {
        profile,
        approved_digest,
    })
}

pub(in crate::project) struct VerifiedArtifact {
    profile: &'static str,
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
    pub(super) format: AssetFormat,
    profile: String,
    approved_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) plan_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) semantic_sources: Vec<SourceIdentity>,
    execution: String,
    coverage: String,
    verification: String,
}

impl Receipt {
    pub(super) fn pdf_proof(&self) -> Option<VerifiedArtifact> {
        (self.profile == PROFILE_PDF).then(|| VerifiedArtifact {
            profile: PROFILE_PDF,
            approved_digest: self.approved_digest.clone(),
        })
    }

    pub(super) fn version_id(&self) -> Uuid {
        self.version_id
    }

    pub(super) fn animated_png(&self) -> bool {
        self.profile == super::animation::PROFILE
    }

    pub(in crate::project) fn source_digest(&self) -> &str {
        &self.source_digest
    }

    pub(in crate::project) fn verified(
        target_id: Uuid,
        batch_id: Uuid,
        source: SourceIdentity,
        asset: &AssetRef,
        proof: VerifiedArtifact,
    ) -> Self {
        let (policy_id, policy_digest) = proof_policy(asset.format, proof.profile);
        Self {
            schema_version: 1,
            target_id,
            batch_id,
            version_id: asset.version_id,
            source_version_id: source.version_id,
            source_digest: source.sha256,
            policy_id: policy_id.into(),
            policy_digest: policy_digest.into(),
            output_digest: asset.sha256.clone(),
            output_bytes: asset.bytes,
            format: asset.format,
            profile: proof.profile.into(),
            approved_digest: proof.approved_digest,
            plan_digest: None,
            semantic_sources: Vec::new(),
            execution: "Completed".into(),
            coverage: "Complete".into(),
            verification: "Passed".into(),
        }
    }

    pub(in crate::project) fn bind_redaction_plan(mut self, plan_digest: String) -> Self {
        self.plan_digest = Some(plan_digest);
        self
    }

    pub(in crate::project) fn bind_semantic_plan(
        mut self,
        plan_digest: String,
        sources: Vec<SourceIdentity>,
    ) -> Self {
        self.plan_digest = Some(plan_digest);
        self.semantic_sources = sources;
        self
    }

    fn matches(&self, asset: &AssetRef) -> bool {
        let (policy_id, policy_digest) = proof_policy(asset.format, &self.profile);
        self.schema_version == 1
            && self.version_id == asset.version_id
            && self.policy_id == policy_id
            && self.policy_digest == policy_digest
            && self.output_digest == asset.sha256
            && self.output_bytes == asset.bytes
            && asset.format == self.format
            && matches!(
                (self.format, self.profile.as_str()),
                (AssetFormat::Png, PROFILE_PNG)
                    | (AssetFormat::Png, super::animation::PROFILE)
                    | (AssetFormat::Pdf, PROFILE_PDF)
                    | (AssetFormat::Glb, PROFILE_GLB)
                    | (AssetFormat::Wav, super::av::WAVE_PROFILE)
                    | (AssetFormat::Mkv, super::av::VIDEO_PROFILE)
                    | (AssetFormat::Zip, super::archive::PROFILE)
            )
            && self.execution == "Completed"
            && self.coverage == "Complete"
            && self.verification == "Passed"
            && self.approved_digest.len() == 64
            && self.source_digest.len() == 64
    }
}

fn proof_policy(format: AssetFormat, profile: &str) -> (&'static str, &'static str) {
    if profile == super::animation::PROFILE {
        return (ANIMATION_POLICY_ID, ANIMATION_POLICY_DIGEST);
    }
    producer_policy(format)
}

pub(in crate::project) fn producer_policy(format: AssetFormat) -> (&'static str, &'static str) {
    match format {
        AssetFormat::Glb => (SCENE_POLICY_ID, SCENE_POLICY_DIGEST),
        AssetFormat::Mkv | AssetFormat::Wav => (AV_POLICY_ID, AV_POLICY_DIGEST),
        AssetFormat::Zip => (ZIP_POLICY_ID, ZIP_POLICY_DIGEST),
        _ => (POLICY_ID, POLICY_DIGEST),
    }
}

pub(in crate::project) fn public_policy_label(id: &str) -> &'static str {
    match id {
        POLICY_ID => "Raster and page reconstruction",
        ANIMATION_POLICY_ID => "Animation reconstruction",
        SCENE_POLICY_ID => "Static scene reconstruction",
        AV_POLICY_ID => "Audio and video reconstruction",
        ZIP_POLICY_ID => "Archive reconstruction",
        _ => "Restricted reconstruction",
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
    let row: Option<(Vec<u8>, String)> = connection.query_row(
        "SELECT receipt, policy_digest FROM privacy_receipts WHERE version_id = ?1 AND output_digest = ?2",
        params![asset.version_id.to_string(), asset.sha256], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?;
    let receipt = row
        .and_then(|(bytes, policy)| {
            serde_json::from_slice::<Receipt>(&bytes)
                .ok()
                .filter(|receipt| receipt.policy_digest == policy)
        })
        .filter(|receipt| receipt.matches(asset))
        .ok_or_else(|| {
            rejected("A current, complete verification receipt is required for every file")
        })?;
    Ok(receipt)
}

pub(in crate::project) fn rejected(message: &'static str) -> Error {
    Error::Link("RELEASE_GATE_REJECTED", message)
}
