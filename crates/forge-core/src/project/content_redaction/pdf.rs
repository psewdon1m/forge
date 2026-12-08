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
            receipts::{self, PagePixels},
            svg,
        },
    },
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

const MAX_PAGES: u32 = 128;

pub(super) fn document_renderer(format: AssetFormat) -> Option<&'static str> {
    match format {
        AssetFormat::Pdf => Some("pdfjs-6.5.438/privacy-display-rgb200-v1"),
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

#[derive(Deserialize, Serialize)]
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

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PagePlan {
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

    fn draft_binding(&self) -> Result<String> {
        let render = &self.render;
        let pixels = &render.pixels;
        Ok(digest(&serde_json::to_vec(&(
            &self.renderer,
            self.source_version,
            render.page,
            render.page_count,
            &render.source_sha256,
            &render.runtime_sha256,
            &self.original_pixel_sha256,
            render.raster_output,
            pixels.width,
            pixels.height,
            pixels.width_mpt,
            pixels.height_mpt,
        ))?))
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
            let (bytes, identity) =
                SourceSnapshot::read(self, file, sequence::MAX_SOURCE_BYTES, || Ok(()))?
                    .into_parts();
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
            word::verify_package(&bytes)?;
            publish_export(destination, |output| Ok(output.write_all(&bytes)?))?;
            return Ok(StagedRedactionDocument {
                format,
                sha256: identity.sha256,
                staged_sha256: None,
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
        let limit = if format == AssetFormat::Pdf {
            receipts::MAX_RASTER_BYTES
        } else {
            2 * 1024 * 1024
        };
        let mut digest = String::new();
        publish_export(destination, |output| {
            digest = SourceSnapshot::copy(self, file, output, limit, || Ok(()))?.sha256;
            Ok(())
        })?;
        Ok(StagedRedactionDocument {
            format,
            sha256: digest,
            staged_sha256: None,
            expected_pages: None,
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
        let valid_output = if svg::supported(format) {
            render.raster_output == Some(AssetFormat::Png) && render.page_count == 1
        } else if sequence::renderer(format) == Some(renderer) {
            render.raster_output == Some(AssetFormat::Pdf)
                || render.raster_output == Some(AssetFormat::Png)
                    && render.page_count == 1
                    && format != AssetFormat::Png
        } else {
            render.raster_output.is_none()
        };
        if !(1..=MAX_PAGES).contains(&render.page_count)
            || !valid_output
            || !(1..=render.page_count).contains(&render.page)
            || !(1..=14_400_000).contains(&render.pixels.width_mpt)
            || !(1..=14_400_000).contains(&render.pixels.height_mpt)
            || !(1..=20_000_000)
                .contains(&(u64::from(render.pixels.width) * u64::from(render.pixels.height)))
            || ![
                &render.source_sha256,
                &render.preview_sha256,
                &render.pixels.pixel_sha256,
            ]
            .iter()
            .all(|value| is_digest(value))
            || (if office::supported(format) {
                !render.runtime_sha256.as_deref().is_some_and(is_digest)
            } else {
                render.runtime_sha256.is_some()
            })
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
            original_pixel_sha256: Some(original_pixel_sha256),
        };
        let bytes = serde_json::to_vec(&plan)?;
        let approval_token = digest(&bytes);
        let saved: Option<Vec<u8>> = self.connection.query_row(
            "SELECT plan FROM privacy_redaction_pdf_pages WHERE target_id = ?1 AND source_version_id = ?2 AND page = ?3",
            params![target.to_string(), source.to_string(), page], |row| row.get(0),
        ).optional()?;
        let approved = saved
            .as_deref()
            .and_then(|value| serde_json::from_slice::<PagePlan>(value).ok());
        let draft = approved.filter(|previous| {
            let before = &previous.render;
            let after = &plan.render;
            previous.source_version == source
                && previous.renderer == renderer
                && before.page == page
                && before.source_sha256 == after.source_sha256
                && before.page_count == after.page_count
                && before.runtime_sha256 == after.runtime_sha256
                && before.raster_output == after.raster_output
                && (
                    before.pixels.width,
                    before.pixels.height,
                    before.pixels.width_mpt,
                    before.pixels.height_mpt,
                ) == (
                    after.pixels.width,
                    after.pixels.height,
                    after.pixels.width_mpt,
                    after.pixels.height_mpt,
                )
        });
        let approval_outdated = saved.is_some()
            && !draft.as_ref().is_some_and(|previous| {
                previous.current(source, page, renderer)
                    && previous.original_pixel_sha256 == plan.original_pixel_sha256
            });
        let key = (target, source, page);
        let binding = plan.draft_binding()?;
        if let Some(token) = token {
            if token != approval_token {
                return Err(render_mismatch());
            }
            qr_review.require_complete()?;
            self.require_current_draft_regions(key, &binding, &plan.regions)?;
            if saved.as_deref() != Some(&bytes) {
                self.connection.execute(
                    "INSERT INTO privacy_redaction_pdf_pages (target_id, source_version_id, page, plan) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(target_id, source_version_id, page) DO UPDATE SET plan = excluded.plan",
                    params![target.to_string(), source.to_string(), page, bytes],
                )?;
                self.redaction_outputs.remove(&target);
            }
        }
        let approved_regions = if token.is_some() {
            Some(plan.regions)
        } else {
            draft.map(|plan| plan.regions)
        };
        let approved = token.is_some() || saved.is_some() && !approval_outdated;
        let draft = self.register_redaction_draft(
            key,
            drafts::DraftScope {
                binding,
                width,
                height,
                baseline: approved_regions.clone().unwrap_or_default(),
                approved,
            },
        )?;
        Ok(PdfRedactionReview {
            approval_token,
            approval_outdated,
            approved_regions,
            draft,
            qr_review,
        })
    }

    pub(super) fn pdf_page_status(
        &self,
        target: Uuid,
        source: Uuid,
        renderer: &str,
    ) -> Result<(Option<u32>, Vec<u32>)> {
        let mut count = None;
        let mut reviewed = Vec::new();
        for (page, plan) in self.pdf_plans(target, source)? {
            if plan.current(source, page, renderer) {
                count = Some(plan.render.page_count);
                reviewed.push(page);
            }
        }
        Ok((count, reviewed))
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

    fn pdf_plans(&self, target: Uuid, source: Uuid) -> Result<BTreeMap<u32, PagePlan>> {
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
        Ok(plans.into_values().collect())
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
        source: Uuid,
        renderer: &str,
    ) -> Result<String> {
        Ok(digest(&serde_json::to_vec(
            &self.complete_pdf_plan(target, source, renderer)?,
        )?))
    }

    pub(super) fn prepare_redacted_pdf(
        &self,
        target: Uuid,
        source: &mut SourceFile,
        rendered: &PreparedRedactionPdf,
        renderer: &str,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Prepared> {
        let approved = self.complete_pdf_plan(target, source.version_id(), renderer)?;
        let identity = SourceSnapshot::copy(
            self,
            source,
            &mut io::sink(),
            receipts::MAX_RASTER_BYTES,
            &mut *checkpoint,
        )?;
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
        if serde_json::from_slice::<Vec<PagePixels>>(&measured).map_err(|_| render_mismatch())?
            != expected
        {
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
            approval_digest: digest(&serde_json::to_vec(&approved)?),
            verification,
        })
    }
}
