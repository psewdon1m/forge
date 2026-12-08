use serde::{Deserialize, Serialize};

use super::{Result, facts::NeutralDocument, valid_hash};
use crate::{
    Error,
    project::privacy::{budget::MAX_CANONICAL_PAGE_PIXELS, receipts::PagePixels},
};

pub(super) const PROFILE: &str = "semantic-counterfactual-render-v1";
pub(super) const CASES: [&str; 2] = ["short-identity", "long-multirecord"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Variant {
    pub id: &'static str,
    pub document: NeutralDocument,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SemanticRender {
    preview_sha256: Option<String>,
    baseline: RenderProof,
    variants: [VariantProof; 2],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VariantProof {
    id: String,
    proof: RenderProof,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RenderProof {
    page_count: u32,
    #[serde(default)]
    text: String,
    pixels: Option<PagePixels>,
    artifact_sha256: Option<String>,
}

pub(super) struct VerifiedRender {
    pub preview_sha256: String,
    pub pixels: PagePixels,
    pub artifact_sha256: String,
}

pub(super) fn leak(description: &'static str) -> Error {
    Error::Link("COUNTERFACTUAL_LEAK", description)
}

impl SemanticRender {
    pub(super) fn verify(self, document: NeutralDocument) -> Result<VerifiedRender> {
        if self.baseline.page_count != 1
            || self
                .variants
                .iter()
                .any(|variant| variant.proof.page_count != 1)
        {
            return Err(leak(
                "The public template or a counterfactual changed the single-page layout",
            ));
        }
        let expected_text = document.expected_text();
        let baseline = self.baseline;
        if baseline.text != expected_text {
            return Err(Error::Link(
                "UNSUPPORTED_CLAIM",
                "The rendered public summary contains missing or unsupported text",
            ));
        }
        for (expected_case, variant) in CASES.into_iter().zip(&self.variants) {
            if variant.id != expected_case
                || variant.proof.pixels != baseline.pixels
                || variant.proof.artifact_sha256 != baseline.artifact_sha256
                || variant.proof.text != expected_text
            {
                return Err(leak(
                    "A counterfactual changed the approved text, pixels, geometry or PDF bytes",
                ));
            }
        }
        let incomplete = || leak("The rendered counterfactual proof is incomplete");
        let pixels = baseline.pixels.ok_or_else(incomplete)?;
        let artifact_sha256 = baseline
            .artifact_sha256
            .filter(|hash| valid_hash(hash))
            .ok_or_else(incomplete)?;
        let preview_sha256 = self
            .preview_sha256
            .filter(|hash| valid_hash(hash))
            .ok_or_else(incomplete)?;
        if !valid_hash(&pixels.pixel_sha256)
            || !(1..=14_400_000).contains(&pixels.width_mpt)
            || !(1..=14_400_000).contains(&pixels.height_mpt)
            || !(1..=MAX_CANONICAL_PAGE_PIXELS)
                .contains(&(u64::from(pixels.width) * u64::from(pixels.height)))
        {
            return Err(incomplete());
        }
        Ok(VerifiedRender {
            preview_sha256,
            pixels,
            artifact_sha256,
        })
    }
}
