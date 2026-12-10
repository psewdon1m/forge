use std::{fs::File, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{Confidence, ForensicReport, Result, Scratch};
use crate::local_tool::{ToolOutput, run_bounded};

const CHECK: &str = "PNG parser agreement";
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Complete,
    Partial,
    Limit,
    Unsupported,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Comparison {
    status: Status,
    strict: Option<Reading>,
    decoder: Option<Reading>,
    frame_controls: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reading {
    #[serde(flatten)]
    layout: Layout,
    pixel_digests: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Layout {
    dimensions: [u32; 2],
    animation_frames: Option<usize>,
    separate_poster: bool,
}

pub(super) fn inspect(report: &mut ForensicReport, name: &str, bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX_BYTES {
        report.check(
            CHECK,
            "limit",
            "The PNG exceeds the bounded parser comparison input size.",
        );
        return Ok(());
    }
    let scratch = Scratch::new(name, bytes)?;
    let response = run_bounded(
        &std::env::current_exe()?,
        &scratch.directory,
        &["--inspect-png-comparison"],
        File::open(&scratch.file)?.into(),
        (Duration::from_secs(8), 32 * 1024),
        &mut || Ok(()),
    )?;
    let comparison: Comparison = match response {
        ToolOutput::Complete(bytes) => match serde_json::from_slice(&bytes) {
            Ok(report) => report,
            Err(_) => {
                report.check(
                    CHECK,
                    "unavailable",
                    "The PNG comparison worker returned no usable response.",
                );
                return Ok(());
            }
        },
        ToolOutput::TimedOut | ToolOutput::OutputLimit => {
            report.check(
                CHECK,
                "limit",
                "The PNG comparison exceeded its time or output budget.",
            );
            return Ok(());
        }
        ToolOutput::Failed => {
            report.check(
                CHECK,
                "unavailable",
                "The PNG comparison worker could not finish.",
            );
            return Ok(());
        }
    };
    let (status, detail) = match comparison.status {
        Status::Complete => (
            "complete",
            "Compared canvas size, frame layout and decoded pixels for the strict RGB8 profile.",
        ),
        Status::Partial => (
            "partial",
            "At least one reader could not establish the expected PNG or APNG representation.",
        ),
        Status::Limit => (
            "limit",
            "The decoded PNG or APNG representations exceed the comparison budget.",
        ),
        Status::Unsupported => (
            "unsupported",
            "This encoding is outside the strict RGB8 PNG and full-frame APNG profiles.",
        ),
    };
    report.check(CHECK, status, detail);
    let evidence = match (comparison.strict, comparison.decoder) {
        (Some(strict), Some(decoder)) => {
            let mut differences = Vec::new();
            if strict.layout.dimensions != decoder.layout.dimensions {
                differences.push("dimensions");
            }
            if strict.layout.animation_frames != decoder.layout.animation_frames {
                differences.push("frameCount");
            }
            if strict.layout.separate_poster != decoder.layout.separate_poster {
                differences.push("separatePoster");
            }
            if strict.pixel_digests != decoder.pixel_digests {
                differences.push("decodedPixels");
            }
            if differences.is_empty() {
                return Ok(());
            }
            json!({"metric": "representation", "disagreementFields": differences,
                "strictReading": strict.layout, "decoderReading": decoder.layout})
        }
        (None, None) => return Ok(()),
        (strict, decoder) => {
            let decoded_frames = decoder
                .as_ref()
                .and_then(|reading| reading.layout.animation_frames);
            if strict.is_none()
                && let (Some(count), Some(frames)) = (comparison.frame_controls, decoded_frames)
                && count != frames
            {
                json!({"metric": "frameCount", "frameControlCount": count, "decoderFrameCount": frames,
                    "strictAccepted": false, "decoderAccepted": true})
            } else {
                json!({"metric": "parserAcceptance", "strictAccepted": strict.is_some(), "decoderAccepted": decoder.is_some(),
                    "strictReading": strict.map(|value| value.layout), "decoderReading": decoder.map(|value| value.layout)})
            }
        }
    };
    report.finding(
        "parserDisagreement",
        "PNG readers disagree about the image representation",
        Confidence::Observed,
        "Strict RGB8 verifier and PNG decoder",
        evidence,
    );
    Ok(())
}
