mod assertion;
mod counterfactual;
mod facts;
mod links;
mod native;
mod policy;
pub(super) mod visual;

pub use counterfactual::SemanticRender;
pub(super) use policy::DisclosurePolicy;

use std::{
    collections::HashSet,
    fs::File,
    io::{self, Seek, Write},
    path::PathBuf,
};

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{
    AssetFormat, AssetRef, Content, Error, Project, Result, SourceFile, Space, Uuid,
    analysis::document_text::semantic_docx_text,
    digest,
    metadata_cleaner::{ephemeral, read_bounded},
    privacy::{
        receipts::{self, PagePixels, Receipt},
        source_snapshot::{SourceIdentity, SourceSnapshot},
    },
};
use crate::{
    data_links::{self, DataType},
    dataset, text_input,
    workflow::{Document, SEMANTIC_DEIDENTIFICATION},
};
use facts::{Evidence, NeutralDocument, neutral_document};

const MAX_FILES: usize = 32;
const MAX_DOCX: u64 = 8 * 1024 * 1024;
const MAX_VISUAL_SOURCE: u64 = 32 * 1024 * 1024;
const MAX_TOTAL: u64 = super::content_redaction::sequence::MAX_RAW_SOURCE_BYTES;
const RENDERER: &str = "neutral-report-v1/electron-45.4.1/pdfjs-6.5.438";

pub(super) struct Batch {
    id: Uuid,
    asset: AssetRef,
    file: File,
    signal_approval: Option<Approval>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedSemanticPdf {
    destination: PathBuf,
    render: SemanticRender,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceReview {
    source: usize,
    format: Option<AssetFormat>,
    coverage: &'static str,
    evidence: Vec<Evidence>,
    issue: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<Uuid>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pages: Vec<visual::PageCoverage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    policy: DisclosurePolicy,
    sources: Vec<SourceReview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<NeutralDocument>,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<String>,
    blocked: Option<&'static str>,
    link_indicators: usize,
    rare_role: bool,
    coverage: &'static str,
    inference_risk: &'static str,
    assertion_profile: &'static str,
    link_audit: links::Audit,
    counterfactual: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    counterfactual_variants: Option<[counterfactual::Variant; 2]>,
    visual_review_required: Vec<VisualReviewPage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VisualReviewPage {
    source_version: Uuid,
    page: u32,
    viewed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Approval {
    schema_version: u8,
    renderer: String,
    snapshot: String,
    policy_digest: String,
    sources: Vec<SourceIdentity>,
    document: NeutralDocument,
    preview_sha256: String,
    pixels: PagePixels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    visual_profile: Option<String>,
    #[serde(default)]
    auditor: String,
    #[serde(default)]
    counterfactual_profile: String,
    #[serde(default)]
    assertion_profile: String,
    #[serde(default)]
    artifact_sha256: String,
}

impl Draft {
    fn release_document(&self) -> Result<NeutralDocument> {
        if let Some(code) = self.blocked {
            return Err(Error::Link(
                code,
                "The connected sources do not establish a verifiable summary under the current disclosure policy. Open Semantic De-identification for details.",
            ));
        }
        self.document.ok_or_else(review_required)
    }

    fn verify_render(
        self,
        snapshot: &str,
        sources: Vec<SourceIdentity>,
        render: SemanticRender,
    ) -> Result<Approval> {
        if self.snapshot.as_deref() != Some(snapshot) {
            return Err(outdated());
        }
        let document = self.release_document()?;
        let render = render.verify(document)?;
        Ok(Approval {
            schema_version: 4,
            renderer: RENDERER.into(),
            snapshot: snapshot.into(),
            policy_digest: digest(&serde_json::to_vec(&self.policy)?),
            sources,
            document,
            preview_sha256: render.preview_sha256,
            pixels: render.pixels,
            visual_profile: self
                .sources
                .iter()
                .any(|source| source.version.is_some())
                .then(|| visual::PROFILE.into()),
            auditor: links::PROFILE.into(),
            counterfactual_profile: counterfactual::PROFILE.into(),
            assertion_profile: assertion::PROFILE.into(),
            artifact_sha256: render.artifact_sha256,
        })
    }
}

fn review_required() -> Error {
    Error::Link(
        "SEMANTIC_REVIEW_REQUIRED",
        "Approve the new document and its residual inference risk before publication",
    )
}

fn outdated() -> Error {
    Error::Link(
        "SEMANTIC_APPROVAL_OUTDATED",
        "The connected sources, policy or rendered report changed. Review it again",
    )
}

fn unsupported() -> Error {
    Error::Link(
        "SEMANTIC_INPUT_UNSUPPORTED",
        "The source does not have a complete inventory in the current semantic profile",
    )
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn source_limit(format: AssetFormat) -> Result<u64> {
    match format {
        AssetFormat::Txt | AssetFormat::Md | AssetFormat::Json => {
            Ok(text_input::MAX_DOCUMENT_BYTES)
        }
        AssetFormat::Docx => Ok(MAX_DOCX),
        AssetFormat::Raw => Ok(super::content_redaction::sequence::MAX_RAW_SOURCE_BYTES),
        format if format.is_table() => dataset::source_table_limit(format).ok_or_else(unsupported),
        format if visual::supported(format) => Ok(MAX_VISUAL_SOURCE),
        _ => Err(unsupported()),
    }
}

pub(crate) fn validate_policy(config: &serde_json::Value) -> Result<()> {
    DisclosurePolicy::from_config(config).map(|_| ())
}

fn text(bytes: &[u8], format: AssetFormat) -> Result<std::borrow::Cow<'_, str>> {
    let invalid = || {
        Error::Link(
            "SEMANTIC_TEXT_ENCODING",
            "Use valid UTF-8, UTF-16 with a BOM, or recognizable Windows-1251 text",
        )
    };
    let (decoded, _) =
        text_input::decode(bytes, text_input::legacy_format(format)).ok_or_else(invalid)?;
    if decoded.contains('\0') {
        return Err(invalid());
    }
    Ok(match decoded {
        std::borrow::Cow::Borrowed(text) => text.trim_start_matches('\u{feff}').into(),
        owned => owned,
    })
}

impl Project {
    fn semantic_input(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<(Vec<SourceFile>, usize, DisclosurePolicy)> {
        let node = space.nodes.iter().find(|node| node.id == target &&
            matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == SEMANTIC_DEIDENTIFICATION))
            .ok_or(Error::Invalid("Choose a Semantic De-identification object"))?;
        let workflow = Document::from_content(&node.content)?;
        let policy = DisclosurePolicy::from_config(&workflow.config)?;
        let (files, unavailable) = self.privacy_linked_inputs(space, target)?;
        if files.len() > MAX_FILES
            || files
                .iter()
                .map(SourceFile::bytes)
                .fold(0_u64, u64::saturating_add)
                > MAX_TOTAL
        {
            return Err(Error::Link(
                "SEMANTIC_SOURCE_LIMIT",
                "The sources exceed the Semantic input file count or byte budget",
            ));
        }
        Ok((files, unavailable, policy))
    }

    fn semantic_inventory(&self, target: Uuid) -> Result<(Draft, Vec<SourceIdentity>)> {
        let (space, _, _) = self.read_data_head()?;
        let (files, unavailable, policy) = self.semantic_input(&space, target)?;
        let mut identities = Vec::new();
        let mut inventories = Vec::new();
        let mut reports = Vec::new();
        let mut visual_hashes = Vec::new();
        let mut visual_review_required = Vec::new();
        let mut blocked =
            (files.is_empty() || unavailable != 0).then_some("SEMANTIC_INPUT_INCOMPLETE");
        for (index, mut source) in files.into_iter().enumerate() {
            let format = source.format();
            let version = source.version_id();
            let result = (|| {
                let format = format.ok_or_else(unsupported)?;
                if visual::supported(format) {
                    let identity = SourceSnapshot::copy(
                        self,
                        &mut source,
                        &mut io::sink(),
                        source_limit(format)?,
                        || Ok(()),
                    )?;
                    let scan = self.semantic_visual_scan(target, &identity)?;
                    return Ok((identity, scan.inventory.clone(), Some(scan)));
                }
                let limit = source_limit(format)?;
                if format.is_table() && source.bytes() > limit {
                    return Err(Error::Link(
                        "SEMANTIC_TABLE_LIMIT",
                        "The source exceeds the supported table size",
                    ));
                }
                let (bytes, identity) =
                    SourceSnapshot::read(self, &mut source, limit, || Ok(()))?.into_parts();
                let inventory = match format {
                    AssetFormat::Docx => {
                        facts::inventory(&semantic_docx_text(&bytes, &mut || Ok(()))?)?
                    }
                    AssetFormat::Json => facts::structured(&text(&bytes, format)?)?,
                    AssetFormat::Md => native::markdown(&text(&bytes, format)?)?,
                    format if format.is_table() => native::table(&bytes, format)?,
                    _ => facts::inventory(&text(&bytes, format)?)?,
                };
                Ok::<_, Error>((identity, inventory, None))
            })();
            match result {
                Ok((identity, inventory, visual)) => {
                    let coverage = if let Some(scan) = visual {
                        visual_hashes.push((version, &scan.hash));
                        let pages = inventory
                            .evidence
                            .iter()
                            .filter(|item| {
                                policy.allowed_facts.contains(&item.fact.disclosure_kind())
                            })
                            .filter_map(|item| item.visual.as_ref().map(|place| place.page))
                            .collect::<std::collections::BTreeSet<_>>();
                        visual_review_required.extend(pages.into_iter().map(|page| {
                            VisualReviewPage {
                                source_version: version,
                                page,
                                viewed: self.semantic_visual_viewed(target, version, page),
                            }
                        }));
                        "Visible pages and states scanned with local OCR"
                    } else if format == Some(AssetFormat::Docx) {
                        "Final body text"
                    } else if format == Some(AssetFormat::Md) {
                        "Markdown body read directly"
                    } else if format.is_some_and(AssetFormat::is_table) {
                        "Table cells read directly"
                    } else {
                        "Bounded text profile"
                    };
                    reports.push(SourceReview {
                        source: index + 1,
                        format,
                        coverage,
                        evidence: inventory.evidence.clone(),
                        issue: None,
                        version: visual.map(|_| version),
                        pages: visual.map_or_else(Vec::new, |scan| scan.pages.clone()),
                    });
                    identities.push(identity);
                    inventories.push((index + 1, inventory));
                }
                Err(error) => {
                    blocked.get_or_insert(error.code());
                    reports.push(SourceReview {
                        source: index + 1,
                        format,
                        coverage: "Incomplete",
                        evidence: Vec::new(),
                        issue: Some(error.code()),
                        version: format
                            .filter(|&format| visual::supported(format))
                            .map(|_| version),
                        pages: Vec::new(),
                    });
                }
            }
        }
        let (mut document, emitted, mut counterfactual_variants) = if blocked.is_none() {
            match neutral_document(&inventories, &policy) {
                Ok((document, emitted, variants)) => (Some(document), emitted, Some(variants)),
                Err(error) => {
                    blocked = Some(error.code());
                    (None, Default::default(), None)
                }
            }
        } else {
            (None, Default::default(), None)
        };
        let link_audit = links::Audit::build(&inventories, &policy, &emitted);
        let inference_risk = if link_audit.block_reason.is_some() {
            blocked.get_or_insert("SEMANTIC_LINKABILITY");
            document = None;
            counterfactual_variants = None;
            "Blocked by the supplied recipient context"
        } else if link_audit.link_count > 0
            || link_audit.unique_roles > 0
            || link_audit.uncertain_visual_clues > 0
            || link_audit.ambiguous_actor_records > 0
        {
            "Review required for observed clues"
        } else {
            "Inconclusive in the supplied recipient context"
        };
        let coverage = if blocked == Some("UNSUPPORTED_CLAIM") {
            "Inconclusive for the supported assertion profile"
        } else if blocked.is_some() {
            "Incomplete"
        } else if !visual_hashes.is_empty() {
            "Complete for the supported text and visible-page OCR profiles"
        } else if reports
            .iter()
            .any(|report| report.format.is_some_and(AssetFormat::is_table))
        {
            "Complete for the supported text and table profiles"
        } else {
            "Complete for the supported text profile"
        };
        identities.sort_by_key(|source| source.version_id);
        visual_hashes.sort_by_key(|&(version, _)| version);
        let snapshot = document
            .as_ref()
            .map(|document| -> Result<String> {
                let bytes = serde_json::to_vec(&(
                    RENDERER,
                    links::PROFILE,
                    counterfactual::PROFILE,
                    assertion::PROFILE,
                    &policy,
                    &identities,
                    document,
                    &visual_hashes,
                    &link_audit,
                    &counterfactual_variants,
                ))?;
                Ok(digest(&bytes))
            })
            .transpose()?;
        let counterfactual = match &counterfactual_variants {
            Some(_) => "Model checked. Render verification pending",
            None if blocked == Some("COUNTERFACTUAL_LEAK") => {
                "Protected attributes changed the neutral model"
            }
            None => "Unavailable",
        };
        Ok((
            Draft {
                policy,
                sources: reports,
                document,
                snapshot,
                blocked,
                link_indicators: link_audit.link_count,
                rare_role: link_audit.unique_roles > 0,
                coverage,
                inference_risk,
                assertion_profile: assertion::PROFILE,
                link_audit,
                counterfactual,
                counterfactual_variants,
                visual_review_required,
            },
            identities,
        ))
    }

    pub fn semantic_review(&self, target: Uuid) -> Result<serde_json::Value> {
        Ok(serde_json::to_value(self.semantic_inventory(target)?.0)?)
    }

    pub fn review_semantic_raster(
        &mut self,
        target: Uuid,
        snapshot: &str,
        render: SemanticRender,
        approval_token: Option<&str>,
        risk_accepted: bool,
    ) -> Result<serde_json::Value> {
        let (draft, sources) = self.semantic_inventory(target)?;
        if draft.snapshot.as_deref() != Some(snapshot) {
            return Err(outdated());
        }
        if approval_token.is_some() && draft.visual_review_required.iter().any(|page| !page.viewed)
        {
            return Err(Error::Link(
                "SEMANTIC_VISUAL_PAGE_NOT_REVIEWED",
                "Open every source page that supports an allowed assertion before approval",
            ));
        }
        let approval = draft.verify_render(snapshot, sources, render)?;
        let serialized = serde_json::to_vec(&approval)?;
        let token = digest(&serialized);
        let saved = self.semantic_approval(target)?;
        if let Some(expected) = approval_token {
            if !risk_accepted {
                return Err(review_required());
            }
            if expected != token {
                return Err(outdated());
            }
            if saved.as_deref() != Some(&serialized) {
                self.connection.execute(
                    "INSERT INTO privacy_semantic_approvals (target_id, plan) VALUES (?1, ?2) \
                    ON CONFLICT (target_id) DO UPDATE SET plan = excluded.plan",
                    params![target.to_string(), serialized],
                )?;
                self.semantic_outputs.remove(&target);
            }
        }
        Ok(serde_json::json!({
            "approvalToken": token,
            "approved": approval_token.is_some() || saved.as_deref() == Some(&serialized),
            "counterfactual": "Two variants match the public text, layout, pixels and PDF bytes"
        }))
    }

    pub fn revoke_semantic_approval(&mut self, target: Uuid) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        self.semantic_input(&space, target)?;
        self.connection.execute(
            "DELETE FROM privacy_semantic_approvals WHERE target_id = ?1",
            [target.to_string()],
        )?;
        self.semantic_outputs.remove(&target);
        Ok(())
    }

    fn semantic_approval(&self, target: Uuid) -> Result<Option<Vec<u8>>> {
        Ok(self
            .connection
            .query_row(
                "SELECT plan FROM privacy_semantic_approvals WHERE target_id = ?1",
                [target.to_string()],
                |row| row.get(0),
            )
            .optional()?)
    }

    fn current_semantic_approval(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<(Approval, String, Vec<SourceFile>)> {
        let bytes = self
            .semantic_approval(target)?
            .ok_or_else(review_required)?;
        let approval: Approval = serde_json::from_slice(&bytes).map_err(|_| outdated())?;
        let sources = self.validate_semantic_approval(space, target, &approval)?;
        Ok((approval, digest(&bytes), sources))
    }

    fn validate_semantic_approval(
        &self,
        space: &Space,
        target: Uuid,
        approval: &Approval,
    ) -> Result<Vec<SourceFile>> {
        let (mut sources, unavailable, policy) = self.semantic_input(space, target)?;
        sources.sort_by_key(SourceFile::version_id);
        let has_visual = sources
            .iter()
            .any(|source| source.format().is_some_and(visual::supported));
        if unavailable != 0
            || sources.is_empty()
            || sources.len() != approval.sources.len()
            || approval.schema_version != 4
            || approval.renderer != RENDERER
            || approval.auditor != links::PROFILE
            || approval.counterfactual_profile != counterfactual::PROFILE
            || approval.assertion_profile != assertion::PROFILE
            || !valid_hash(&approval.artifact_sha256)
            || approval.visual_profile.as_deref() != has_visual.then_some(visual::PROFILE)
            || approval.policy_digest != digest(&serde_json::to_vec(&policy)?)
            || sources
                .iter()
                .zip(&approval.sources)
                .any(|(current, approved)| current.version_id() != approved.version_id)
        {
            return Err(outdated());
        }
        Ok(sources)
    }

    fn require_semantic_signal(space: &Space, target: Uuid) -> Result<()> {
        if data_links::resolved_links(&space.nodes, &space.links)
            .iter()
            .any(|link| {
                link.data_type == DataType::Signal
                    && link.target.node_id == target
                    && link.target.port_id == "trigger"
            })
        {
            Ok(())
        } else {
            Err(review_required())
        }
    }

    pub fn semantic_release_work(
        &self,
        target: Uuid,
        from_signal: bool,
    ) -> Result<serde_json::Value> {
        let (space, _, _) = self.read_data_head()?;
        if from_signal {
            Self::require_semantic_signal(&space, target)?;
            let (draft, _) = self.semantic_inventory(target)?;
            return Ok(serde_json::json!({
                "document": draft.release_document()?,
                "counterfactualVariants": draft.counterfactual_variants,
                "snapshot": draft.snapshot,
            }));
        }
        let (approval, _, sources) = self.current_semantic_approval(&space, target)?;
        self.check_semantic_snapshots(sources, &approval.sources, &mut || Ok(()))?;
        Ok(serde_json::json!({
            "document": approval.document,
            "counterfactualVariants": approval.document.render_variants()
        }))
    }

    fn check_semantic_snapshots(
        &self,
        sources: Vec<SourceFile>,
        input: &[SourceIdentity],
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<()> {
        for (mut source, expected) in sources.into_iter().zip(input) {
            let limit = source_limit(source.format().ok_or_else(unsupported)?)?;
            if SourceSnapshot::copy(self, &mut source, &mut io::sink(), limit, &mut *checkpoint)?
                != *expected
            {
                return Err(outdated());
            }
        }
        Ok(())
    }

    pub fn run_semantic_release(
        &mut self,
        target: Uuid,
        batch: Uuid,
        prepared: PreparedSemanticPdf,
        signal_snapshot: Option<&str>,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        let (approval, plan_digest) = if let Some(snapshot) = signal_snapshot {
            Self::require_semantic_signal(&space, target)?;
            let (draft, sources) = self.semantic_inventory(target)?;
            let approval = draft.verify_render(snapshot, sources, prepared.render)?;
            let digest = digest(&serde_json::to_vec(&approval)?);
            (approval, digest)
        } else {
            let (approval, plan_digest, _) = self.current_semantic_approval(&space, target)?;
            let proof = prepared.render.verify(approval.document)?;
            if proof.pixels != approval.pixels
                || proof.artifact_sha256 != approval.artifact_sha256
                || proof.preview_sha256 != approval.preview_sha256
            {
                return Err(counterfactual::leak(
                    "The rebuilt public document differs from the approved layout or bytes",
                ));
            }
            (approval, plan_digest)
        };
        let pdf = read_bounded(&prepared.destination, receipts::MAX_RASTER_BYTES)?;
        let asset = AssetRef {
            asset_id: Uuid::new_v4(),
            version_id: Uuid::new_v4(),
            name: "file-0001.pdf".into(),
            format: AssetFormat::Pdf,
            bytes: pdf.len() as u64,
            sha256: digest(&pdf),
        };
        if asset.sha256 != approval.artifact_sha256 {
            return Err(counterfactual::leak(
                "The published PDF differs from the approved PDF bytes",
            ));
        }
        let expected = serde_json::to_vec(std::slice::from_ref(&approval.pixels))?;
        let proof = receipts::verify_pdf(&pdf, &expected, &asset, &mut checkpoint)?;
        let (space, _, _) = self.read_data_head()?;
        let current_sources = if signal_snapshot.is_some() {
            Self::require_semantic_signal(&space, target)?;
            self.validate_semantic_approval(&space, target, &approval)?
        } else {
            let (_, current_digest, sources) = self.current_semantic_approval(&space, target)?;
            if current_digest != plan_digest {
                return Err(outdated());
            }
            sources
        };
        self.check_semantic_snapshots(current_sources, &approval.sources, &mut checkpoint)?;
        let mut file = ephemeral()?;
        file.write_all(&pdf)?;
        file.rewind()?;
        checkpoint()?;
        let primary = approval.sources.first().cloned().ok_or_else(outdated)?;
        let receipt = Receipt::verified(target, batch, primary, &asset, proof)
            .bind_semantic_plan(plan_digest, approval.sources.clone());
        receipts::replace_batch(&self.connection, target, &[receipt])?;
        self.semantic_outputs.insert(
            target,
            Batch {
                id: batch,
                asset,
                file,
                signal_approval: signal_snapshot.is_some().then_some(approval),
            },
        );
        Ok(())
    }

    pub(super) fn semantic_assets(&self, target: Uuid) -> Vec<AssetRef> {
        self.semantic_outputs
            .get(&target)
            .map(|batch| vec![batch.asset.clone()])
            .unwrap_or_default()
    }

    pub(super) fn semantic_batch(&self, target: Uuid, id: Uuid) -> Option<Vec<AssetRef>> {
        let batch = self.semantic_outputs.get(&target)?;
        (batch.id == id).then(|| vec![batch.asset.clone()])
    }

    pub(super) fn semantic_has_version(&self, version: Uuid) -> bool {
        self.semantic_outputs
            .values()
            .any(|batch| batch.asset.version_id == version)
    }

    pub(super) fn open_semantic_asset(&self, asset: &AssetRef) -> Result<Option<File>> {
        self.semantic_outputs
            .values()
            .find(|batch| &batch.asset == asset)
            .map(|batch| {
                let mut file = batch.file.try_clone()?;
                file.rewind()?;
                Ok(file)
            })
            .transpose()
    }

    pub(super) fn semantic_release_inputs(
        &self,
        space: &Space,
        target: Uuid,
        plan_digest: Option<&str>,
        expected: &[SourceIdentity],
    ) -> Result<Vec<SourceFile>> {
        let signal_approval = self
            .semantic_outputs
            .get(&target)
            .and_then(|batch| batch.signal_approval.as_ref());
        let (approved, digest, sources) = if let Some(approval) = signal_approval {
            Self::require_semantic_signal(space, target)?;
            (
                approval.sources.clone(),
                digest(&serde_json::to_vec(approval)?),
                self.validate_semantic_approval(space, target, approval)?,
            )
        } else {
            let (approval, digest, sources) = self.current_semantic_approval(space, target)?;
            (approval.sources, digest, sources)
        };
        let ids: HashSet<_> = expected.iter().map(|source| source.version_id).collect();
        if plan_digest != Some(digest.as_str())
            || approved != expected
            || ids.len() != expected.len()
        {
            return Err(outdated());
        }
        Ok(sources)
    }

    pub(super) fn semantic_table(&self, target: Uuid) -> Vec<[String; 5]> {
        let Some(batch) = self.semantic_outputs.get(&target) else {
            return Vec::new();
        };
        let (policy, risk, approval) = if batch.signal_approval.is_some() {
            (
                "Configured disclosure policy",
                "Evaluated under the supplied recipient context",
                "Verified on incoming Signal",
            )
        } else {
            ("Reviewed disclosure", "Reviewed by operator", "Approved")
        };
        [
            ("Policy", policy),
            ("Coverage", "Supported reconstruction profile"),
            ("Reconstruction", "Allowed facts and fixed template"),
            ("Counterfactual tests", "Passed for the template"),
            ("Inference risk", risk),
            ("Approval", approval),
            ("Independent verification", "Passed"),
        ]
        .map(|(field, value)| {
            [
                "1".into(),
                "Result".into(),
                field.into(),
                value.into(),
                "Derived".into(),
            ]
        })
        .into()
    }
}
