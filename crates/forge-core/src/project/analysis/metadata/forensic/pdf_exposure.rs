use std::{fs::File, time::Duration};

use serde::Deserialize;
use serde_json::json;

use super::{Confidence, ForensicReport, Result, Scratch};
use crate::{
    local_tool::{ToolOutput, run_bounded},
    research::MAX_PDF_BYTES,
};

const CHECK: &str = "PDF covering fills";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Coverage {
    Complete,
    Partial,
    Limit,
    Unsupported,
    Invalid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scan {
    coverage: Coverage,
    pages_checked: usize,
    findings: Vec<Cover>,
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
        report.check(
            CHECK,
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
        (Duration::from_secs(5), 128 * 1024),
        &mut || Ok(()),
    )?;
    let scan: Scan = match output {
        ToolOutput::Complete(bytes) => match serde_json::from_slice(&bytes) {
            Ok(response) => response,
            Err(_) => {
                report.check(
                    CHECK,
                    "unavailable",
                    "The PDF exposure worker returned no usable response.",
                );
                return Ok(());
            }
        },
        ToolOutput::TimedOut | ToolOutput::OutputLimit => {
            report.check(
                CHECK,
                "limit",
                "The PDF exposure worker reached its time or output limit.",
            );
            return Ok(());
        }
        ToolOutput::Failed => {
            report.check(
                CHECK,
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
    };
    report.check(CHECK, status, detail);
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
