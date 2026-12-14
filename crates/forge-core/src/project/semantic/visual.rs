use std::{
    collections::{BTreeMap, BTreeSet},
    io,
    path::Path,
};

use serde::{Deserialize, Serialize};

use super::{
    AssetFormat, Error, Project, Result, SourceFile, SourceIdentity, SourceSnapshot, Uuid, digest,
    facts::{self, Inventory},
    outdated, source_limit, unsupported, valid_hash,
};
use crate::project::content_redaction::{office, pdf::StagedRedactionDocument};
use crate::project::privacy::{
    budget::{BatchBudget, MAX_CANONICAL_PAGE_PIXELS, MAX_CANONICAL_PAGES},
    pdf_source,
};

pub(super) const PROFILE: &str = "visible-rgb-v1/tesseract-7.0.0/tessdata-fast-4.1.0/eng+rus";
const MAX_TEXT: usize = 256 * 1024;
const MAX_SOURCE_PIXELS: u64 = 256_000_000;
pub(super) const MIN_CONFIDENCE: u8 = 80;

pub(in crate::project) type Scans = BTreeMap<Uuid, BTreeMap<Uuid, Scan>>;

pub(in crate::project) struct Scan {
    pub(super) identity: SourceIdentity,
    pub(super) hash: String,
    pub(super) inventory: Inventory,
    pub(super) pages: Vec<PageCoverage>,
    office: Option<OfficeProof>,
    viewed: BTreeSet<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VisualResult {
    sha256: String,
    profile: String,
    page_count: usize,
    pages: Vec<Page>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    office: Option<OfficeProof>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OfficeProof {
    staged_sha256: String,
    runtime_sha256: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    number: u32,
    width: u32,
    height: u32,
    pixel_sha256: String,
    native_text_differs: bool,
    lines: Vec<Line>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    text: String,
    #[serde(rename = "box")]
    rect: [u32; 4],
    confidence: u8,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Location {
    pub(super) page: u32,
    #[serde(rename = "box")]
    rect: [u32; 4],
    pub(super) confidence: u8,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageCoverage {
    number: u32,
    width: u32,
    height: u32,
    #[serde(skip)]
    pixel_sha256: String,
    native_text_differs: bool,
    line_count: usize,
}

pub(super) fn raster(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Png
            | AssetFormat::Jpeg
            | AssetFormat::Gif
            | AssetFormat::Webp
            | AssetFormat::Tiff
            | AssetFormat::Raw
    )
}

pub(super) fn supported(format: AssetFormat) -> bool {
    raster(format)
        || !format.is_table() && office::supported(format)
        || matches!(
            format,
            AssetFormat::Pdf | AssetFormat::Svg | AssetFormat::Svgz
        )
}

pub(super) fn pending() -> Error {
    Error::Link(
        "SEMANTIC_VISUAL_REVIEW_NEEDED",
        "Every visible page or state needs a complete OCR scan",
    )
}

fn incomplete() -> Error {
    Error::Link(
        "SEMANTIC_OCR_INCOMPLETE",
        "The visible source could not be inventoried within the semantic OCR profile",
    )
}

fn identity(
    project: &Project,
    file: &mut SourceFile,
    format: AssetFormat,
) -> Result<SourceIdentity> {
    SourceSnapshot::copy(
        project,
        file,
        &mut io::sink(),
        source_limit(format)?,
        || Ok(()),
    )
}

impl VisualResult {
    fn scan(self, identity: SourceIdentity, format: AssetFormat) -> Result<Scan> {
        if self.sha256 != identity.sha256 {
            return Err(outdated());
        }
        if self.profile != PROFILE
            || self.page_count != self.pages.len()
            || !(1..=MAX_CANONICAL_PAGES as usize).contains(&self.page_count)
            || (matches!(
                format,
                AssetFormat::Jpeg | AssetFormat::Raw | AssetFormat::Svg | AssetFormat::Svgz
            ) && self.page_count != 1)
        {
            return Err(incomplete());
        }
        let hash = digest(&serde_json::to_vec(&self)?);
        let mut budget = BatchBudget::new(MAX_CANONICAL_PAGE_PIXELS, MAX_SOURCE_PIXELS);
        let mut source_text = String::new();
        let mut locations = Vec::new();
        let mut page_starts = BTreeSet::new();
        let mut coverage = Vec::with_capacity(self.page_count);
        for (index, page) in self.pages.into_iter().enumerate() {
            let pixels = u64::from(page.width) * u64::from(page.height);
            if page.number as usize != index + 1
                || !(1..=MAX_CANONICAL_PAGE_PIXELS).contains(&pixels)
                || !valid_hash(&page.pixel_sha256)
                || page.lines.len() > 256
                || (format != AssetFormat::Pdf
                    && !office::supported(format)
                    && page.native_text_differs)
            {
                return Err(incomplete());
            }
            budget.charge(pixels).map_err(|_| {
                Error::Link(
                    "SEMANTIC_SCAN_PIXEL_LIMIT",
                    "The source exceeds the visible OCR pixel limit",
                )
            })?;
            page_starts.insert(locations.len());
            for (index, line) in page.lines.iter().enumerate() {
                let [x, y, width, height] = line.rect;
                if width == 0
                    || height == 0
                    || x.saturating_add(width) > page.width
                    || y.saturating_add(height) > page.height
                    || line.confidence > 100
                    || line.text.is_empty()
                    || line.text.len() > 2048
                    || line.text.chars().any(char::is_control)
                {
                    return Err(incomplete());
                }
                source_text.push_str(&line.text);
                source_text.push('\n');
                if source_text.len() > MAX_TEXT {
                    return Err(Error::Limit);
                }
                locations.push((
                    index + 1,
                    Location {
                        page: page.number,
                        rect: line.rect,
                        confidence: line.confidence,
                    },
                ));
            }
            coverage.push(PageCoverage {
                number: page.number,
                width: page.width,
                height: page.height,
                pixel_sha256: page.pixel_sha256,
                native_text_differs: page.native_text_differs,
                line_count: page.lines.len(),
            });
        }
        // Read the whole source in order so quoted or fenced text stays guarded across pages.
        let mut inventory = facts::inventory_with_breaks(&source_text, &page_starts)?;
        inventory.links.locate(&locations);
        let checked_location = |line: usize| {
            let (page_line, location) = &locations[line - 1];
            if location.confidence < MIN_CONFIDENCE {
                return Err(Error::Link(
                    "SEMANTIC_OCR_LOW_CONFIDENCE",
                    "An apparent assertion has insufficient OCR confidence. Provide a clearer source",
                ));
            }
            Ok((*page_line, location))
        };
        for evidence in &mut inventory.evidence {
            let (line, location) = checked_location(evidence.line)?;
            if let Some(assertion) = evidence.assertion.as_mut()
                && let Some(antecedent) = assertion.antecedent_line
            {
                let (page_line, antecedent_location) = checked_location(antecedent)?;
                assertion.antecedent_line = Some(page_line);
                assertion.antecedent_visual = Some(antecedent_location.clone());
            }
            evidence.line = line;
            evidence.visual = Some(location.clone());
        }
        Ok(Scan {
            identity,
            hash,
            inventory,
            pages: coverage,
            office: self.office,
            viewed: BTreeSet::new(),
        })
    }
}

impl Project {
    fn semantic_visual_file(
        &self,
        target: Uuid,
        version: Uuid,
    ) -> Result<(SourceFile, AssetFormat)> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, _) = self.semantic_input(&space, target)?;
        let file = files
            .into_iter()
            .find(|source| source.version_id() == version)
            .ok_or_else(outdated)?;
        let format = file
            .format()
            .filter(|&format| supported(format))
            .ok_or_else(unsupported)?;
        Ok((file, format))
    }

    pub fn semantic_visual_inputs(&mut self, target: Uuid) -> Result<Vec<Uuid>> {
        let (space, _, _) = self.read_data_head()?;
        let (files, _, _) = self.semantic_input(&space, target)?;
        let mut current = BTreeSet::new();
        let mut missing = Vec::new();
        for mut file in files {
            let Some(format) = file.format().filter(|&format| supported(format)) else {
                continue;
            };
            let version = file.version_id();
            let cached = self
                .semantic_visual
                .get(&target)
                .and_then(|scans| scans.get(&version));
            if cached.is_some_and(|scan| {
                identity(self, &mut file, format).is_ok_and(|source| source == scan.identity)
            }) {
                current.insert(version);
            } else {
                missing.push(version);
            }
        }
        if let Some(scans) = self.semantic_visual.get_mut(&target) {
            scans.retain(|id, _| current.contains(id));
        }
        Ok(missing)
    }

    pub fn stage_semantic_visual(
        &self,
        target: Uuid,
        version: Uuid,
        destination: &Path,
    ) -> Result<StagedRedactionDocument> {
        let (mut file, format) = self.semantic_visual_file(target, version)?;
        self.stage_privacy_document(&mut file, format, raster(format), destination)
    }

    pub fn record_semantic_visual(
        &mut self,
        target: Uuid,
        version: Uuid,
        result: VisualResult,
    ) -> Result<()> {
        let (mut file, format) = self.semantic_visual_file(target, version)?;
        let identity = if office::supported(format) {
            let (bytes, identity) =
                SourceSnapshot::read(self, &mut file, office::MAX_OFFICE_BYTES, || Ok(()))?
                    .into_parts();
            if result.sha256 != identity.sha256 {
                return Err(outdated());
            }
            let rendered = office::prepare(format, &bytes)?;
            let staged_digest = rendered
                .bytes
                .as_deref()
                .map_or_else(|| identity.sha256.clone(), digest);
            if !result.office.as_ref().is_some_and(|proof| {
                proof.staged_sha256 == staged_digest && valid_hash(&proof.runtime_sha256)
            }) || rendered
                .pages
                .is_some_and(|pages| result.page_count != pages as usize)
            {
                return Err(incomplete());
            }
            identity
        } else {
            if result.office.is_some() {
                return Err(incomplete());
            }
            if format == AssetFormat::Pdf {
                let (bytes, identity) =
                    SourceSnapshot::read(self, &mut file, source_limit(format)?, || Ok(()))?
                        .into_parts();
                if result.sha256 != identity.sha256 {
                    return Err(outdated());
                }
                if pdf_source::check(&bytes, &mut || Ok(()))? as usize != result.page_count {
                    return Err(incomplete());
                }
                identity
            } else {
                identity(self, &mut file, format)?
            }
        };
        let scan = result.scan(identity, format)?;
        if self.semantic_visual.len() >= 8 && !self.semantic_visual.contains_key(&target) {
            self.semantic_visual.pop_first();
        }
        self.semantic_visual
            .entry(target)
            .or_default()
            .insert(version, scan);
        Ok(())
    }

    pub fn semantic_visual_proof(
        &self,
        target: Uuid,
        version: Uuid,
        page: u32,
    ) -> Result<serde_json::Value> {
        let (mut file, format) = self.semantic_visual_file(target, version)?;
        let current = identity(self, &mut file, format)?;
        let scan = self.semantic_visual_scan(target, &current)?;
        let proof = scan
            .pages
            .iter()
            .find(|proof| proof.number == page)
            .ok_or_else(outdated)?;
        let mut result = serde_json::json!({ "sha256": current.sha256, "pageCount": scan.pages.len(), "pixelSha256": proof.pixel_sha256 });
        if let Some(office) = &scan.office {
            result["office"] = serde_json::to_value(office)?;
        }
        Ok(result)
    }

    pub fn mark_semantic_visual_viewed(
        &mut self,
        target: Uuid,
        version: Uuid,
        page: u32,
        sha256: &str,
    ) -> Result<()> {
        let scans = self.semantic_visual.get_mut(&target).ok_or_else(pending)?;
        let scan = scans.get_mut(&version).ok_or_else(pending)?;
        if !scan
            .pages
            .iter()
            .any(|proof| proof.number == page && proof.pixel_sha256 == sha256)
        {
            return Err(outdated());
        }
        scan.viewed.insert(page);
        Ok(())
    }

    pub(super) fn semantic_visual_scan(
        &self,
        target: Uuid,
        identity: &SourceIdentity,
    ) -> Result<&Scan> {
        self.semantic_visual
            .get(&target)
            .and_then(|scans| scans.get(&identity.version_id))
            .filter(|scan| &scan.identity == identity)
            .ok_or_else(pending)
    }

    pub(super) fn semantic_visual_viewed(&self, target: Uuid, version: Uuid, page: u32) -> bool {
        self.semantic_visual
            .get(&target)
            .and_then(|scans| scans.get(&version))
            .is_some_and(|scan| scan.viewed.contains(&page))
    }
}
