use std::{fs::File, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{Confidence, ForensicReport, Result, Scratch};
use crate::{
    local_tool::{ToolOutput, run_bounded},
    research::MAX_PDF_BYTES,
};

const CHECK: &str = "PDF covering fills";

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Coverage {
    Complete,
    Partial,
    Limit,
    Unsupported,
    Invalid,
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scan {
    coverage: Coverage,
    pages_checked: usize,
    findings: Vec<Cover>,
    page_tree: PageTree,
    catalog_attachments: CatalogAttachments,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageTree {
    coverage: Coverage,
    pages: usize,
    declared_pages: Option<usize>,
    visible_boxes: Vec<Option<[f64; 4]>>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct CatalogAttachments {
    coverage: Coverage,
    entries: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cover {
    page: usize,
    paint_operation: usize,
    rectangle: [f64; 4],
    earlier_text_operations: usize,
    earlier_image_operations: usize,
}

pub(super) fn inspect(report: &mut ForensicReport, name: &str, bytes: &[u8]) -> Result<()> {
    if bytes.len() as u64 > MAX_PDF_BYTES {
        stop(
            report,
            Coverage::Limit,
            "limit",
            "The PDF exceeds the bounded content-stream input size.",
        );
        return Ok(());
    }
    let scratch = Scratch::new(name, bytes)?;
    let output = run_bounded(
        &std::env::current_exe()?,
        &scratch.directory,
        &["--inspect-pdf-exposure"],
        File::open(&scratch.file)?.into(),
        (Duration::from_secs(12), 256 * 1024),
        &mut || Ok(()),
    )?;
    let scan: Scan = match output {
        ToolOutput::Complete(bytes) => match serde_json::from_slice(&bytes) {
            Ok(response) => response,
            Err(_) => {
                stop(
                    report,
                    Coverage::Unavailable,
                    "unavailable",
                    "The PDF exposure worker returned no usable response.",
                );
                return Ok(());
            }
        },
        ToolOutput::TimedOut => {
            stop(
                report,
                Coverage::Limit,
                "limit",
                "The covering-fill scan stopped after its 12-second worker deadline.",
            );
            return Ok(());
        }
        ToolOutput::OutputLimit => {
            stop(
                report,
                Coverage::Limit,
                "limit",
                "The covering-fill worker exceeded its 256 KiB response budget.",
            );
            return Ok(());
        }
        ToolOutput::Failed => {
            stop(
                report,
                Coverage::Unavailable,
                "unavailable",
                "The PDF exposure worker could not complete.",
            );
            return Ok(());
        }
    };
    let (status, detail) = match scan.coverage {
        Coverage::Complete => (
            "complete",
            "Checked supported page drawing operators for opaque rectangular fills over earlier content.",
        ),
        Coverage::Partial => (
            "partial",
            "Some page operators, resources, or clipping behavior could not be checked for covering fills.",
        ),
        Coverage::Limit => (
            "limit",
            "The PDF content streams exceeded the page, operation, or finding budget.",
        ),
        Coverage::Unsupported => (
            "unsupported",
            "The PDF content streams are encrypted or unsupported for this check.",
        ),
        Coverage::Invalid => ("partial", "The PDF could not be parsed for covering fills."),
        Coverage::Unavailable => ("unavailable", "The PDF exposure worker could not complete."),
    };
    report.check(
        CHECK,
        status,
        format!(
            "{detail} Scanned {} of {} indexed pages. The page scan is capped at 128 pages.",
            scan.pages_checked, scan.page_tree.pages
        ),
    );
    if matches!(scan.page_tree.coverage, Coverage::Complete)
        && let Some(declared) = scan.page_tree.declared_pages
        && declared != scan.page_tree.pages
    {
        report.finding(
            "pdfPageCountDeclarationMismatch",
            "The PDF declares a different page count than its page tree contains",
            Confidence::Observed,
            "PDF catalog and page tree",
            json!({"declaredPageCount": declared, "pageTreeCount": scan.page_tree.pages}),
        );
    }
    report.pdf_page_tree = Some(scan.page_tree);
    report.pdf_catalog_attachments = Some(scan.catalog_attachments);
    for cover in scan.findings {
        report.finding(
            "possiblePdfCoveringFill",
            "A later opaque PDF fill overlaps earlier content",
            Confidence::Hypothesis,
            "PDF page drawing order and geometry",
            json!({
                "page": cover.page,
                "pagesChecked": scan.pages_checked,
                "paintOperation": cover.paint_operation,
                "rectangleUserSpace": cover.rectangle,
                "earlierTextOperations": cover.earlier_text_operations,
                "earlierImageOperations": cover.earlier_image_operations,
            }),
        );
    }
    Ok(())
}

fn stop(
    report: &mut ForensicReport,
    coverage: Coverage,
    status: &'static str,
    detail: &'static str,
) {
    report.pdf_page_tree = Some(PageTree {
        coverage,
        pages: 0,
        declared_pages: None,
        visible_boxes: Vec::new(),
    });
    report.pdf_catalog_attachments = Some(CatalogAttachments {
        coverage,
        entries: None,
    });
    report.check(CHECK, status, detail);
}
