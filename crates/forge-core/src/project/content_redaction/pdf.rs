use std::{
    collections::BTreeMap,
    io::{self, Write},
    path::{Path, PathBuf},
};

use super::{
    AssetFormat, Error, Prepared, Project, RedactionRegion, Result, SourceFile, SourceSnapshot,
    Uuid, digest, drafts, office, outdated, qr, raster, recheck_source, review_required, sequence,
    unsupported, word,
};
use crate::{
    assets::publish_export,
    project::{
        metadata_cleaner::read_bounded,
        privacy::{
            animation,
            budget::{BatchBudget, MAX_CANONICAL_PAGE_PIXELS, MAX_CANONICAL_PAGES},
            capability_registry::verified_animation_profile,
            pdf_source,
            receipts::{self, PagePixels},
            svg,
        },
    },
    text_input,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};

pub(super) fn document_renderer(format: AssetFormat) -> Option<&'static str> {
    match format {
        AssetFormat::Pdf => Some("pdfjs-6.5.438/privacy-display-rgb200-v1/source-check-v1"),
        AssetFormat::Txt
        | AssetFormat::Md
        | AssetFormat::Csv
        | AssetFormat::Tsv
        | AssetFormat::Json => {
            Some("literal-text-v1/electron-45.4.1/pdfjs-6.5.438/privacy-display-rgb200-v1")
        }
        AssetFormat::Docx => Some("docx-editor-2.42.0/private-pages-v1"),
        AssetFormat::Xlsx => Some("libreoffice-7.4/visible-calc-pages-v1/pdfjs-6.5.438"),
        AssetFormat::Pptx => Some("libreoffice-7.4/visible-slides-v1/pdfjs-6.5.438"),
        AssetFormat::Odt => Some("libreoffice-7.4/visible-writer-pages-v1/pdfjs-6.5.438"),
        AssetFormat::Svg | AssetFormat::Svgz => Some(svg::RENDERER),
        _ => None,
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRedactionRender {
    page: u32,
    page_count: u32,
    source_sha256: String,
    preview_sha256: String,
    pixels: PagePixels,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raster_output: Option<AssetFormat>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DocumentRaster {
    page_count: u32,
    source_sha256: String,
    runtime_sha256: Option<String>,
    raster_output: Option<AssetFormat>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftRasterSet {
    document: DocumentRaster,
    pages: Vec<DraftRasterPage>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DraftRasterPage {
    page: u32,
    pixels: PagePixels,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PagePlan {
    schema_version: u8,
    renderer: String,
    source_version: Uuid,
    render: PdfRedactionRender,
    regions: Vec<RedactionRegion>,
    #[serde(default)]
    original_pixel_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedRedactionPdf {
    sha256: String,
    destination: PathBuf,
    plan: PathBuf,
    runtime_sha256: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfRedactionReview {
    approval_token: String,
    approval_outdated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    outdated_pages: Vec<u32>,
    approved_regions: Option<Vec<RedactionRegion>>,
    draft: drafts::DraftView,
    qr_review: qr::QrReview,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedRedactionDocument {
    format: AssetFormat,
    sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    staged_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected_pages: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected_sheets: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raster_sequence: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    svg_viewport: Option<svg::Viewport>,
}

fn render_mismatch() -> Error {
    Error::Link(
        "RENDER_MISMATCH",
        "The rendered PDF pages differ from the approved previews",
    )
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl PagePlan {
    fn current(&self, source: Uuid, page: u32, renderer: &str) -> bool {
        self.schema_version == 2
            && self.renderer == renderer
            && self.source_version == source
            && self.render.page == page
            && self.original_pixel_sha256.as_deref().is_some_and(is_digest)
    }

    fn releases_animation(&self, preserve: bool, format: Option<AssetFormat>) -> bool {
        preserve
            && format.is_some_and(verified_animation_profile)
            && self.render.raster_output == Some(AssetFormat::Pdf)
    }
}

fn page_approval_digest(plans: &[PagePlan], animated: bool) -> Result<String> {
    let bytes = if animated {
        serde_json::to_vec(&(animation::PROFILE, plans))?
    } else {
        serde_json::to_vec(plans)?
    };
    Ok(digest(&bytes))
}

impl DocumentRaster {
    fn from_review(render: &PdfRedactionRender) -> Self {
        Self {
            page_count: render.page_count,
            source_sha256: render.source_sha256.clone(),
            runtime_sha256: render.runtime_sha256.clone(),
            raster_output: render.raster_output,
        }
    }

    fn valid(&self, format: AssetFormat, renderer: &str) -> bool {
        let valid_output = if svg::supported(format) {
            self.raster_output == Some(AssetFormat::Png) && self.page_count == 1
        } else if sequence::renderer(format) == Some(renderer) {
            self.raster_output == Some(AssetFormat::Pdf)
                || self.raster_output == Some(AssetFormat::Png)
                    && self.page_count == 1
                    && format != AssetFormat::Png
        } else {
            self.raster_output.is_none()
        };
        (1..=MAX_CANONICAL_PAGES).contains(&self.page_count)
            && valid_output
            && is_digest(&self.source_sha256)
            && if office::supported(format) {
                self.runtime_sha256.as_deref().is_some_and(is_digest)
            } else {
                self.runtime_sha256.is_none()
            }
    }
}

fn valid_page_pixels(pixels: &PagePixels) -> bool {
    (1..=14_400_000).contains(&pixels.width_mpt)
        && (1..=14_400_000).contains(&pixels.height_mpt)
        && (1..=MAX_CANONICAL_PAGE_PIXELS)
            .contains(&(u64::from(pixels.width) * u64::from(pixels.height)))
        && is_digest(&pixels.pixel_sha256)
}

fn page_geometry(pixels: &PagePixels) -> [u32; 4] {
    [
        pixels.width,
        pixels.height,
        pixels.width_mpt,
        pixels.height_mpt,
    ]
}

// Draft identity always uses the original pixels, even when the preview is masked.
struct DraftPage<'a> {
    source: Uuid,
    renderer: &'a str,
    page: u32,
    document: &'a DocumentRaster,
    pixels: &'a PagePixels,
    original_sha256: &'a str,
}

impl DraftPage<'_> {
    fn binding(&self) -> Result<String> {
        let document = self.document;
        let pixels = self.pixels;
        // TIFF drafts still bind to the exact decoded pixels, even when approval must be renewed.
        let draft_renderer = if self.renderer == sequence::TIFF_RENDERER {
            sequence::PREVIOUS_TIFF_RENDERER
        } else {
            self.renderer
        };
        Ok(digest(&serde_json::to_vec(&(
            draft_renderer,
            self.source,
            self.page,
            document.page_count,
            &document.source_sha256,
            &document.runtime_sha256,
            self.original_sha256,
            document.raster_output,
            pixels.width,
            pixels.height,
            pixels.width_mpt,
            pixels.height_mpt,
        ))?))
    }

    fn compatible_approval<'a>(&self, saved: Option<&'a PagePlan>) -> Option<&'a PagePlan> {
        let document = self.document;
        let pixels = self.pixels;
        saved.filter(|plan| {
            let render = &plan.render;
            let same_renderer = plan.renderer == self.renderer
                || (self.renderer == sequence::TIFF_RENDERER
                    && plan.renderer == sequence::PREVIOUS_TIFF_RENDERER
                    && plan.original_pixel_sha256.as_deref() == Some(self.original_sha256));
            plan.source_version == self.source
                && same_renderer
                && render.page == self.page
                && render.source_sha256 == document.source_sha256
                && render.page_count == document.page_count
                && render.runtime_sha256 == document.runtime_sha256
                && render.raster_output == document.raster_output
                && page_geometry(&render.pixels) == page_geometry(pixels)
        })
    }

    fn scope(&self, previous: Option<&PagePlan>) -> Result<drafts::DraftScope> {
        let pixels = self.pixels;
        Ok(drafts::DraftScope {
            binding: self.binding()?,
            width: pixels.width,
            height: pixels.height,
            baseline: previous
                .map(|plan| plan.regions.clone())
                .unwrap_or_default(),
            approved: previous.is_some_and(|plan| {
                plan.current(self.source, self.page, self.renderer)
                    && plan.original_pixel_sha256.as_deref() == Some(self.original_sha256)
            }),
        })
    }
}

impl Project {
    fn redaction_document(
        &self,
        target: Uuid,
        source: Uuid,
    ) -> Result<(SourceFile, AssetFormat, &'static str)> {
        let file = self.redaction_source(target, source)?;
        let format = file.format().ok_or_else(unsupported)?;
        let renderer = self
            .redaction_page_renderer(&file)
            .ok_or_else(unsupported)?;
        Ok((file, format, renderer))
    }

    pub fn stage_redaction_document(
        &self,
        target: Uuid,
        source: Uuid,
        destination: &Path,
    ) -> Result<StagedRedactionDocument> {
        let (mut file, format, renderer) = self.redaction_document(target, source)?;
        self.stage_privacy_document(
            &mut file,
            format,
            sequence::renderer(format) == Some(renderer),
            destination,
        )
    }

    pub(in crate::project) fn stage_privacy_document(
        &self,
        file: &mut SourceFile,
        format: AssetFormat,
        raster_sequence: bool,
        destination: &Path,
    ) -> Result<StagedRedactionDocument> {
        if svg::supported(format) {
            let source = svg::stage(self, file, format, destination)?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: source.sha256,
                staged_sha256: Some(source.staged_sha256),
                expected_pages: Some(1),
                expected_sheets: None,
                raster_sequence: None,
                svg_viewport: Some(source.viewport),
            });
        }
        if raster_sequence {
            let limit = if format == AssetFormat::Raw {
                sequence::MAX_RAW_SOURCE_BYTES
            } else {
                sequence::MAX_SOURCE_BYTES
            };
            let (bytes, identity) =
                SourceSnapshot::read(self, file, limit, || Ok(()))?.into_parts();
            let packet = sequence::prepare(&bytes, format)?;
            publish_export(destination, |output| Ok(output.write_all(&packet)?))?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: identity.sha256,
                staged_sha256: Some(digest(&packet)),
                expected_pages: None,
                expected_sheets: None,
                raster_sequence: Some(true),
                svg_viewport: None,
            });
        }
        if format == AssetFormat::Docx {
            let (bytes, identity) =
                SourceSnapshot::read(self, file, word::MAX_DOCX_BYTES, || Ok(()))?.into_parts();
            let normalized = word::prepare_redaction(&bytes)?;
            let staged = normalized.as_deref().unwrap_or(&bytes);
            publish_export(destination, |output| Ok(output.write_all(staged)?))?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: identity.sha256,
                staged_sha256: normalized.as_deref().map(digest),
                expected_pages: None,
                expected_sheets: None,
                raster_sequence: None,
                svg_viewport: None,
            });
        }
        if office::supported(format) {
            let (bytes, identity) =
                SourceSnapshot::read(self, file, office::MAX_OFFICE_BYTES, || Ok(()))?.into_parts();
            let document = office::prepare(format, &bytes)?;
            let input = document.bytes.as_deref().unwrap_or(&bytes);
            publish_export(destination, |output| Ok(output.write_all(input)?))?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: identity.sha256,
                staged_sha256: document.bytes.as_deref().map(digest),
                expected_pages: document.pages,
                expected_sheets: document.sheets,
                raster_sequence: None,
                svg_viewport: None,
            });
        }
        if format != AssetFormat::Pdf {
            let (bytes, identity) =
                SourceSnapshot::read(self, file, text_input::MAX_DOCUMENT_BYTES, || Ok(()))?
                    .into_parts();
            let normalized = text_input::stage_literal(
                &bytes,
                format,
                Error::Link(
                    "REDACTION_TEXT_ENCODING",
                    "Use valid UTF-8, UTF-16 with a BOM, or recognizable Windows-1251 text",
                ),
            )?;
            let staged = normalized.as_deref().unwrap_or(&bytes);
            publish_export(destination, |output| Ok(output.write_all(staged)?))?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: identity.sha256,
                staged_sha256: normalized.as_deref().map(digest),
                expected_pages: None,
                expected_sheets: None,
                raster_sequence: None,
                svg_viewport: None,
            });
        }
        let (bytes, identity) =
            SourceSnapshot::read(self, file, receipts::MAX_RASTER_BYTES, || Ok(()))?.into_parts();
        let page_count = pdf_source::check(&bytes, &mut || Ok(()))?;
        publish_export(destination, |output| Ok(output.write_all(&bytes)?))?;
        Ok(StagedRedactionDocument {
            format,
            sha256: identity.sha256,
            staged_sha256: None,
            expected_pages: Some(page_count),
            expected_sheets: None,
            raster_sequence: None,
            svg_viewport: None,
        })
    }

    pub fn review_redaction_pdf(
        &mut self,
        target: Uuid,
        source: Uuid,
        regions: Vec<RedactionRegion>,
        render: PdfRedactionRender,
        original_raster: Option<&Path>,
        token: Option<&str>,
    ) -> Result<PdfRedactionReview> {
        let (mut file, format, renderer) = self.redaction_document(target, source)?;
        let document = DocumentRaster::from_review(&render);
        if !document.valid(format, renderer)
            || !(1..=render.page_count).contains(&render.page)
            || !valid_page_pixels(&render.pixels)
            || !is_digest(&render.preview_sha256)
        {
            return Err(render_mismatch());
        }
        raster::validate_masks(render.pixels.width, render.pixels.height, &regions)?;
        recheck_source(self, &mut file, &render.source_sha256, || Ok(()))?;
        let (width, height) = (render.pixels.width, render.pixels.height);
        let length = u64::from(width) * u64::from(height) * 3;
        let mut rgb = read_bounded(original_raster.ok_or_else(render_mismatch)?, length)?;
        if rgb.len() as u64 != length {
            return Err(render_mismatch());
        }
        let original_pixel_sha256 = digest(&rgb);
        let qr_review = qr::inspect(&rgb, width, height, &regions);
        raster::mask(&mut rgb, width, height, &regions)?;
        if digest(&rgb) != render.pixels.pixel_sha256 {
            return Err(render_mismatch());
        }
        let page = render.page;
        let plan = PagePlan {
            schema_version: 2,
            renderer: renderer.into(),
            source_version: source,
            render,
            regions,
            original_pixel_sha256: Some(original_pixel_sha256.clone()),
        };
        let bytes = serde_json::to_vec(&plan)?;
        let target_id = target.to_string();
        let source_id = source.to_string();
        let (saved, mut review_epoch): (Option<Vec<u8>>, Option<String>) =
            self.connection.query_row(
                "SELECT (SELECT plan FROM privacy_redaction_pdf_pages
                     WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3),
                    (SELECT review_epoch FROM privacy_redaction_outdated_pages
                     WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3)",
                params![target_id, source_id, page],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
        let approved = saved
            .as_deref()
            .and_then(|value| serde_json::from_slice::<PagePlan>(value).ok());
        let view = DraftPage {
            source,
            renderer,
            page,
            document: &document,
            pixels: &plan.render.pixels,
            original_sha256: &original_pixel_sha256,
        };
        let previous = view.compatible_approval(approved.as_ref());
        let mut scope = view.scope(previous)?;
        let approval_outdated = review_epoch.is_some() || (saved.is_some() && !scope.approved);
        let key = (target, source, page);
        let stale_plan = saved.as_deref().filter(|_| {
            !scope.approved
                && approved
                    .as_ref()
                    .is_some_and(|plan| plan.current(source, page, renderer))
        });
        if let Some(stale_plan) = stale_plan {
            let retired = self.retire_pdf_approvals(target, source, page, stale_plan)?;
            review_epoch = retired.or(review_epoch);
        }
        // An earlier preview token cannot reopen a retired plan even if its pixels return.
        let approval_token = match &review_epoch {
            Some(epoch) => digest(&serde_json::to_vec(&(epoch, &plan))?),
            None => digest(&bytes),
        };
        if let Some(token) = token {
            if token != approval_token {
                return Err(render_mismatch());
            }
            qr_review.require_complete()?;
            self.require_current_draft_regions(key, &scope.binding, &plan.regions)?;
            if saved.as_deref() != Some(&bytes) || review_epoch.is_some() {
                let tx = self.connection.transaction()?;
                tx.execute(
                    "INSERT INTO privacy_redaction_pdf_pages (target_id, source_version_id, page, plan) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(target_id, source_version_id, page) DO UPDATE SET plan = excluded.plan",
                    params![target_id, source_id, page, bytes],
                )?;
                tx.execute(
                    "DELETE FROM privacy_redaction_outdated_pages WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3",
                    params![target_id, source_id, page],
                )?;
                tx.commit()?;
                self.redaction_outputs.remove(&target);
            }
        }
        let approved_regions = if token.is_some() {
            scope.approved = true;
            scope.baseline.clone_from(&plan.regions);
            Some(plan.regions)
        } else {
            previous.map(|plan| plan.regions.clone())
        };
        let draft = self.register_redaction_draft(key, scope)?;
        Ok(PdfRedactionReview {
            approval_token,
            approval_outdated,
            outdated_pages: self.outdated_redaction_pages(target, source)?,
            approved_regions,
            draft,
            qr_review,
        })
    }

    pub fn copy_redaction_mask(
        &mut self,
        target: Uuid,
        source: Uuid,
        request: drafts::RedactionMaskCopy,
        rendered: DraftRasterSet,
    ) -> Result<drafts::MaskCopyResult> {
        let (mut file, format, renderer) = self.redaction_document(target, source)?;
        let document = rendered.document;
        if !document.valid(format, renderer) {
            return Err(render_mismatch());
        }
        let destinations = request.destinations(document.page_count)?;
        if rendered.pages.len() != destinations.len() + 1 {
            return Err(render_mismatch());
        }
        let mut receipts = BTreeMap::new();
        let mut budget = BatchBudget::raster_scan();
        for DraftRasterPage { page, pixels } in rendered.pages {
            if !valid_page_pixels(&pixels) {
                return Err(render_mismatch());
            }
            budget.charge(u64::from(pixels.width) * u64::from(pixels.height))?;
            if receipts.insert(page, pixels).is_some() {
                return Err(render_mismatch());
            }
        }
        let plans = self.pdf_plans(target, source)?;
        let describe_page = |page: u32| -> Result<drafts::DraftCopyPage> {
            let pixels = receipts.get(&page).ok_or_else(render_mismatch)?;
            let view = DraftPage {
                source,
                renderer,
                page,
                document: &document,
                pixels,
                original_sha256: &pixels.pixel_sha256,
            };
            let saved = plans.get(&page);
            let scope = view.scope(view.compatible_approval(saved))?;
            Ok(drafts::DraftCopyPage {
                stale_approval: saved.is_some() && !scope.approved,
                scope,
            })
        };
        let origin = describe_page(request.page)?.scope;
        let pages = destinations
            .into_iter()
            .map(|page| Ok((page, describe_page(page)?)))
            .collect::<Result<BTreeMap<_, _>>>()?;
        recheck_source(self, &mut file, &document.source_sha256, || Ok(()))?;
        self.copy_raster_draft_mask(target, source, &request, origin, pages)
    }

    pub(super) fn pdf_page_status(
        &self,
        target: Uuid,
        source: &SourceFile,
        renderer: &str,
        preserve: bool,
    ) -> Result<(Option<u32>, Vec<u32>, bool)> {
        let mut count = None;
        let mut reviewed = Vec::new();
        let mut animation_release = false;
        let version = source.version_id();
        for (page, plan) in self.pdf_plans(target, version)? {
            if plan.current(version, page, renderer) {
                count = Some(plan.render.page_count);
                reviewed.push(page);
                animation_release |= plan.releases_animation(preserve, source.format());
            }
        }
        Ok((count, reviewed, animation_release))
    }

    pub fn revoke_redaction_pdf_page(
        &mut self,
        target: Uuid,
        source: Uuid,
        page: u32,
    ) -> Result<Option<&'static str>> {
        self.redaction_document(target, source)?;
        let removed = self.connection.execute(
            "DELETE FROM privacy_redaction_pdf_pages WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3",
            params![target.to_string(), source.to_string(), page],
        )?;
        if removed != 0 {
            self.redaction_outputs.remove(&target);
        }
        Ok(self.retain_reopened_masks((target, source, page)))
    }

    pub(super) fn outdated_redaction_pages(&self, target: Uuid, source: Uuid) -> Result<Vec<u32>> {
        let mut query = self.connection.prepare(
            "SELECT page FROM privacy_redaction_outdated_pages
             WHERE target_id = ?1 AND source_version_id = ?2 ORDER BY page",
        )?;
        let rows = query.query_map(params![target.to_string(), source.to_string()], |row| {
            row.get(0)
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn retire_pdf_approvals(
        &mut self,
        target: Uuid,
        source: Uuid,
        page: u32,
        stale_plan: &[u8],
    ) -> Result<Option<String>> {
        // The pages share a rendering context. Retire their approvals in one transaction.
        let tx = self.connection.transaction()?;
        let target_id = target.to_string();
        let source_id = source.to_string();
        let epoch = Uuid::new_v4().to_string();
        let retired = tx.execute(
            "INSERT INTO privacy_redaction_outdated_pages (target_id, source_version_id, page, review_epoch)
             SELECT target_id, source_version_id, page, ?5 FROM privacy_redaction_pdf_pages
             WHERE target_id = ?1 AND source_version_id = ?2 AND EXISTS (
               SELECT 1 FROM privacy_redaction_pdf_pages
               WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3 AND plan = ?4
             ) ON CONFLICT(target_id, source_version_id, page) DO UPDATE SET review_epoch = excluded.review_epoch",
            params![target_id, source_id, page, stale_plan, epoch],
        )?;
        if retired == 0 {
            return Ok(None);
        }
        tx.execute(
            "DELETE FROM privacy_redaction_pdf_pages WHERE target_id = ?1 AND source_version_id = ?2",
            params![target_id, source_id],
        )?;
        tx.commit()?;
        self.redaction_outputs.remove(&target);
        Ok(Some(epoch))
    }

    pub(super) fn pdf_plans(&self, target: Uuid, source: Uuid) -> Result<BTreeMap<u32, PagePlan>> {
        let mut query = self.connection.prepare(
            "SELECT page, plan FROM privacy_redaction_pdf_pages WHERE target_id = ?1 AND source_version_id = ?2",
        )?;
        let stored = query.query_map(params![target.to_string(), source.to_string()], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        let mut plans = BTreeMap::new();
        for row in stored {
            let (page, bytes) = row?;
            plans.insert(
                page,
                serde_json::from_slice(&bytes).map_err(|_| outdated())?,
            );
        }
        Ok(plans)
    }

    fn complete_pdf_plan(
        &self,
        target: Uuid,
        source: Uuid,
        renderer: &str,
    ) -> Result<Vec<PagePlan>> {
        let plans = self.pdf_plans(target, source)?;
        Self::validate_pdf_plan(&plans, source, renderer)?;
        Ok(plans.into_values().collect())
    }

    fn validate_pdf_plan(
        plans: &BTreeMap<u32, PagePlan>,
        source: Uuid,
        renderer: &str,
    ) -> Result<()> {
        let first = plans.get(&1).ok_or_else(review_required)?;
        let count = first.render.page_count;
        if count as usize != plans.len() {
            return Err(review_required());
        }
        if plans.iter().enumerate().any(|(index, (&page, plan))| {
            page as usize != index + 1
                || !plan.current(source, page, renderer)
                || plan.render.page_count != count
                || plan.render.source_sha256 != first.render.source_sha256
                || plan.render.runtime_sha256 != first.render.runtime_sha256
                || plan.render.raster_output != first.render.raster_output
        }) {
            return Err(outdated());
        }
        Ok(())
    }

    pub(super) fn legacy_pdf_mask_pages(
        &self,
        target: Uuid,
        source: Uuid,
    ) -> Result<Vec<(u32, bool)>> {
        Ok(self
            .pdf_plans(target, source)?
            .into_iter()
            .map(|(page, plan)| (page, !plan.regions.is_empty()))
            .collect())
    }

    pub fn check_draft_redaction_page(
        &mut self,
        target: Uuid,
        id: Uuid,
        source: Uuid,
        mut render: PdfRedactionRender,
        original_raster: &Path,
    ) -> Result<Vec<RedactionRegion>> {
        let (_, format, renderer) = self.redaction_document(target, source)?;
        let (space, _, _) = self.read_data_head()?;
        let current = self.redaction_draft_digest(&space, target, source)?;
        let job = self
            .redaction_drafts
            .renders
            .get(&id)
            .filter(|job| job.target == target)
            .ok_or_else(outdated)?;
        if job.digests.get(&source) != Some(&current) {
            return Err(outdated());
        }
        let document = DocumentRaster::from_review(&render);
        let page = render.page;
        if !document.valid(format, renderer)
            || !(1..=document.page_count).contains(&page)
            || !valid_page_pixels(&render.pixels)
        {
            return Err(render_mismatch());
        }
        let (width, height) = (render.pixels.width, render.pixels.height);
        let length = u64::from(width) * u64::from(height) * 3;
        let mut rgb = read_bounded(original_raster, length)?;
        let original_sha256 = digest(&rgb);
        if rgb.len() as u64 != length || original_sha256 != render.pixels.pixel_sha256 {
            return Err(render_mismatch());
        }
        let view = DraftPage {
            source,
            renderer,
            page,
            document: &document,
            pixels: &render.pixels,
            original_sha256: &original_sha256,
        };
        let regions = if let Some((binding, masks)) = self.draft_mask((target, source, page))? {
            if !masks.is_empty() && binding != view.binding()? {
                return Err(outdated());
            }
            masks
        } else {
            let mut legacy = self.pdf_plans(target, source)?;
            match legacy.remove(&page) {
                Some(plan) if !plan.regions.is_empty() => {
                    if view.compatible_approval(Some(&plan)).is_none()
                        || plan.original_pixel_sha256.as_deref() != Some(&original_sha256)
                    {
                        return Err(outdated());
                    }
                    plan.regions
                }
                _ => Vec::new(),
            }
        };
        raster::validate_masks(width, height, &regions)?;
        qr::inspect(&rgb, width, height, &regions).require_complete()?;
        raster::mask(&mut rgb, width, height, &regions)?;
        render.pixels.pixel_sha256 = digest(&rgb);
        let plan = PagePlan {
            schema_version: 2,
            renderer: renderer.into(),
            source_version: source,
            render,
            regions: regions.clone(),
            original_pixel_sha256: Some(original_sha256),
        };
        let job = self
            .redaction_drafts
            .renders
            .get_mut(&id)
            .ok_or_else(outdated)?;
        job.pages.entry(source).or_default().insert(page, plan);
        Ok(regions)
    }

    pub fn pdf_redaction_work(
        &self,
        target: Uuid,
        source: Uuid,
    ) -> Result<Vec<Vec<RedactionRegion>>> {
        let (_, _, renderer) = self.redaction_document(target, source)?;
        Ok(self
            .complete_pdf_plan(target, source, renderer)?
            .into_iter()
            .map(|page| page.regions)
            .collect())
    }

    pub(super) fn pdf_redaction_digest(
        &self,
        target: Uuid,
        source: &SourceFile,
        renderer: &str,
        preserve: bool,
    ) -> Result<String> {
        let approved = self.complete_pdf_plan(target, source.version_id(), renderer)?;
        page_approval_digest(
            &approved,
            approved[0].releases_animation(preserve, source.format()),
        )
    }

    pub(super) fn prepare_redacted_pages(
        &mut self,
        target: Uuid,
        source: &mut SourceFile,
        rendered: Option<&PreparedRedactionPdf>,
        preserve: bool,
        checked: Option<&BTreeMap<u32, PagePlan>>,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Prepared> {
        let renderer = self
            .redaction_page_renderer(source)
            .ok_or_else(unsupported)?;
        let approved = if let Some(checked) = checked {
            Self::validate_pdf_plan(checked, source.version_id(), renderer)?;
            let render = &checked[&1].render;
            if self
                .edited_redaction_pages(target, source.version_id())?
                .into_iter()
                .chain(self.legacy_pdf_mask_pages(target, source.version_id())?)
                .any(|(page, edited)| edited && !checked.contains_key(&page))
            {
                return Err(outdated());
            }
            if checked.len() != render.page_count as usize {
                return Err(render_mismatch());
            }
            checked.values().cloned().collect()
        } else {
            self.complete_pdf_plan(target, source.version_id(), renderer)?
        };
        if approved[0].releases_animation(preserve, source.format()) {
            return self.prepare_redacted_animation(source, &approved, checkpoint);
        }
        let rendered = rendered.ok_or_else(review_required)?;
        let identity = if source.format() == Some(AssetFormat::Pdf) {
            let (bytes, identity) =
                SourceSnapshot::read(self, source, receipts::MAX_RASTER_BYTES, &mut *checkpoint)?
                    .into_parts();
            if pdf_source::check(&bytes, checkpoint)? as usize != approved.len() {
                return Err(render_mismatch());
            }
            identity
        } else {
            SourceSnapshot::copy(
                self,
                source,
                &mut io::sink(),
                receipts::MAX_RASTER_BYTES,
                &mut *checkpoint,
            )?
        };
        if identity.sha256 != rendered.sha256 || identity.sha256 != approved[0].render.source_sha256
        {
            return Err(outdated());
        }
        if rendered.runtime_sha256 != approved[0].render.runtime_sha256 {
            return Err(render_mismatch());
        }
        let expected: Vec<_> = approved
            .iter()
            .map(|page| page.render.pixels.clone())
            .collect();
        let measured = read_bounded(&rendered.plan, receipts::MAX_PDF_PLAN_BYTES)?;
        let measured: Vec<PagePixels> =
            serde_json::from_slice(&measured).map_err(|_| render_mismatch())?;
        if measured != expected {
            // A verified source with new raster geometry needs review even if the change
            // was first seen during a workflow run with the editor closed.
            let changed = approved
                .iter()
                .zip(&measured)
                .find(|(plan, pixels)| page_geometry(&plan.render.pixels) != page_geometry(pixels));
            if let Some((plan, _)) = changed.filter(|_| {
                measured.len() == expected.len() && measured.iter().all(valid_page_pixels)
            }) {
                self.retire_pdf_approvals(
                    target,
                    source.version_id(),
                    plan.render.page,
                    &serde_json::to_vec(plan)?,
                )?;
            }
            return Err(render_mismatch());
        }
        let bytes = read_bounded(&rendered.destination, receipts::MAX_RASTER_BYTES)?;
        let format = approved[0].render.raster_output.unwrap_or(AssetFormat::Pdf);
        let verification = if format == AssetFormat::Png {
            let pixels = expected.first().ok_or_else(render_mismatch)?;
            super::Verification::Png {
                width: pixels.width,
                height: pixels.height,
                pixel_sha256: pixels.pixel_sha256.clone(),
            }
        } else {
            super::Verification::Pdf(serde_json::to_vec(&expected)?)
        };
        Ok(Prepared {
            identity,
            bytes,
            format,
            approval_digest: page_approval_digest(&approved, false)?,
            verification,
        })
    }

    fn prepare_redacted_animation(
        &self,
        source: &mut SourceFile,
        approved: &[PagePlan],
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Prepared> {
        let format = source.format().ok_or_else(unsupported)?;
        let (bytes, identity) =
            SourceSnapshot::read(self, source, sequence::MAX_SOURCE_BYTES, &mut *checkpoint)?
                .into_parts();
        if identity.sha256 != approved[0].render.source_sha256 {
            return Err(outdated());
        }
        let playback = sequence::playback(format, &bytes).map_err(|error| match error {
            Error::Link("CLEAN_ANIMATION_TIMING_UNSUPPORTED", message) => {
                Error::Link("REDACTION_ANIMATION_TIMING_UNSUPPORTED", message)
            }
            other => other,
        })?;
        let mut packet = sequence::prepare_observed(&bytes, format, checkpoint)?;
        drop(bytes);
        let (flags, layout) = sequence::packet_layout(&packet)?;
        if flags != sequence::ANIMATED || layout.len() != approved.len() {
            return Err(render_mismatch());
        }
        for (state, plan) in layout.into_iter().zip(approved) {
            checkpoint()?;
            let rgb = &mut packet[state.pixels];
            let expected = &plan.render.pixels;
            if (state.width, state.height) != (expected.width, expected.height)
                || plan.original_pixel_sha256.as_deref() != Some(digest(rgb).as_str())
            {
                return Err(render_mismatch());
            }
            raster::mask(rgb, state.width, state.height, &plan.regions)?;
            if digest(rgb) != expected.pixel_sha256 {
                return Err(render_mismatch());
            }
        }
        let (bytes, expected) =
            animation::encode(sequence::read_packet(&packet)?, playback, checkpoint)?;
        Ok(Prepared {
            identity,
            bytes,
            format: AssetFormat::Png,
            approval_digest: page_approval_digest(approved, true)?,
            verification: super::Verification::Apng(expected),
        })
    }
}
