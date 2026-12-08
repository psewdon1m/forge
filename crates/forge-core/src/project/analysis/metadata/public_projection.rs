use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{intelligence::StructureIssue, protected, tools::ReaderIssue};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ReportKind {
    Deep,
    Forensic,
    Intelligence,
}

impl ReportKind {
    pub(super) fn parse(value: &str) -> Option<Self> {
        match value {
            "deep" => Some(Self::Deep),
            "forensic" => Some(Self::Forensic),
            "intelligence" => Some(Self::Intelligence),
            _ => None,
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Deep => "Deep",
            Self::Forensic => "Forensic",
            Self::Intelligence => "Intelligence",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Coverage {
    CompleteForReportedReaders,
    Partial,
    Unavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum DownloadMarker {
    Present,
    Absent,
    Unavailable,
}

impl DownloadMarker {
    fn label(&self) -> &'static str {
        match self {
            Self::Present => "Present",
            Self::Absent => "Absent",
            Self::Unavailable => "Unavailable",
        }
    }
}

impl Coverage {
    fn label(&self) -> &'static str {
        match self {
            Self::CompleteForReportedReaders => "Complete for the reported readers",
            Self::Partial => "Partial",
            Self::Unavailable => "Unavailable",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum PdfReadIssue {
    PasswordRequired,
    ReadTimeout,
    ReadFailed,
}

impl PdfReadIssue {
    fn parse(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "passwordRequired" => Some(Self::PasswordRequired),
            "readTimeout" => Some(Self::ReadTimeout),
            "readFailed" => Some(Self::ReadFailed),
            _ => None,
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::PasswordRequired => "Password required",
            Self::ReadTimeout => "Reader time limit",
            Self::ReadFailed => "Reader could not finish",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Measure {
    TagsExtracted,
    StructureBlocks,
    EmbeddedResources,
    ForensicFindings,
    RecoverableResources,
    PdfRevisions,
    TrailingByteRegions,
    ContentUnits,
    AnalysisSignals,
    PagesReported,
    PagesVisited,
    PagesWithText,
    PageOcrAttempts,
    PageOcrCompleted,
    UnreadablePages,
    PagesSkippedAtScanLimit,
    PagesMissedAfterReadInterruption,
    PagesSkippedAtOcrLimit,
    PagesWithOcrRasterFailure,
    PagesWithoutCompleteOcr,
    TimelineTracks,
    FramesExamined,
    FramesWithObjectAnalysis,
    FramesWithTextAnalysis,
    AudioWindows,
    AnalyzedSpeechWindows,
    UnavailableSpeechWindows,
    SpeechLimitMilliseconds,
    DecodedAudioMilliseconds,
    AsrAudioMilliseconds,
    ObservedSilenceMilliseconds,
    AsrUnavailableMilliseconds,
    AsrSkippedAtLimitMilliseconds,
}

impl Measure {
    fn label(&self) -> &'static str {
        match self {
            Self::TagsExtracted => "Tags extracted",
            Self::StructureBlocks => "Structure blocks",
            Self::EmbeddedResources => "Embedded resources",
            Self::ForensicFindings => "Forensic findings",
            Self::RecoverableResources => "Recoverable resources",
            Self::PdfRevisions => "PDF revisions",
            Self::TrailingByteRegions => "Trailing byte regions",
            Self::ContentUnits => "Content units",
            Self::AnalysisSignals => "Analysis signals",
            Self::PagesReported => "Pages reported",
            Self::PagesVisited => "Pages visited",
            Self::PagesWithText => "Pages with selectable text",
            Self::PageOcrAttempts => "Page OCR attempts",
            Self::PageOcrCompleted => "Page OCR completed",
            Self::UnreadablePages => "Unreadable pages",
            Self::PagesSkippedAtScanLimit => "Pages skipped at the scan limit",
            Self::PagesMissedAfterReadInterruption => "Pages missed before the reader stopped",
            Self::PagesSkippedAtOcrLimit => "Pages skipped at the OCR limit",
            Self::PagesWithOcrRasterFailure => "Pages that could not render for OCR",
            Self::PagesWithoutCompleteOcr => "Pages without a complete OCR result",
            Self::TimelineTracks => "Timeline tracks",
            Self::FramesExamined => "Frames examined",
            Self::FramesWithObjectAnalysis => "Frames with object analysis",
            Self::FramesWithTextAnalysis => "Frames with text analysis",
            Self::AudioWindows => "Audio windows",
            Self::AnalyzedSpeechWindows => "Analyzed speech windows",
            Self::UnavailableSpeechWindows => "Unavailable speech windows",
            Self::SpeechLimitMilliseconds => "Speech analysis limit (ms)",
            Self::DecodedAudioMilliseconds => "Decoded audio (ms)",
            Self::AsrAudioMilliseconds => "Audio analyzed by ASR (ms)",
            Self::ObservedSilenceMilliseconds => "Examined digital silence (ms)",
            Self::AsrUnavailableMilliseconds => "Audio without an ASR result (ms)",
            Self::AsrSkippedAtLimitMilliseconds => "Audio beyond the speech analysis limit (ms)",
        }
    }
}

#[derive(Eq, Ord, PartialEq, PartialOrd, Serialize)]
struct ReaderGap {
    reader: &'static str,
    reason: ReaderIssue,
}

fn reader_gaps(kind: ReportKind, report: &Value) -> Vec<ReaderGap> {
    let rows = match kind {
        ReportKind::Deep => items(report, "/extractors"),
        ReportKind::Forensic => items(report, "/checks"),
        ReportKind::Intelligence => return Vec::new(),
    };
    rows.iter()
        .filter_map(|row| {
            let reader = match kind {
                ReportKind::Deep => match row.get("tool")?.as_str()? {
                    "ExifTool" => "ExifTool",
                    "FFprobe" => "FFprobe",
                    "FFprobe frame sample" => "FFprobe frame sample",
                    _ => return None,
                },
                ReportKind::Forensic if row.get("name")?.as_str()? == "Metadata conflicts" => {
                    "ExifTool"
                }
                _ => return None,
            };
            let reason = ReaderIssue::deserialize(row.get("reason")?).ok()?;
            Some(ReaderGap { reader, reason })
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PublicReport {
    schema_version: u8,
    kind: ReportKind,
    coverage: Coverage,
    readers_reported: usize,
    readers_complete: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reader_issues: Vec<ReaderGap>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    structure_issues: BTreeSet<StructureIssue>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    counts: Vec<(Measure, u64)>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    embedded_path_observed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_marker: Option<DownloadMarker>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_read_issue: Option<PdfReadIssue>,
}

impl PublicReport {
    pub(super) fn from_private(kind: ReportKind, report: &Value) -> Self {
        let mut readers_reported = 0;
        let mut readers_complete = 0;
        for reader in [
            "/checks",
            "/extractors",
            "/structure/coverage",
            "/structure/diagnostics",
        ]
        .into_iter()
        .flat_map(|scope| items(report, scope))
        {
            match reader.get("status").and_then(Value::as_str) {
                None | Some("notApplicable") => {}
                Some("complete" | "empty") => {
                    readers_reported += 1;
                    readers_complete += 1;
                }
                _ => readers_reported += 1,
            }
        }
        let coverage = if readers_reported == 0 {
            Coverage::Unavailable
        } else if readers_reported == readers_complete {
            Coverage::CompleteForReportedReaders
        } else {
            Coverage::Partial
        };
        let mut counts = Vec::new();
        let mut structure_issues = BTreeSet::new();
        let mut pdf_read_issue = None;
        let mut embedded_path_observed = false;
        let mut download_marker = None;
        match kind {
            ReportKind::Deep => {
                structure_issues = ["/structure/diagnostics", "/structure/artifacts"]
                    .into_iter()
                    .flat_map(|scope| items(report, scope))
                    .filter_map(|entry| StructureIssue::deserialize(entry.get("reason")?).ok())
                    .collect();
                embedded_path_observed =
                    items(report, "/structure/observations")
                        .iter()
                        .any(|field| {
                            field
                                .pointer("/evidence/protection")
                                .and_then(Value::as_str)
                                == Some("source_embedded_path")
                        })
                        || items(report, "/extractors").iter().any(|reader| {
                            reader
                                .get("protectedPathTags")
                                .and_then(Value::as_array)
                                .is_some_and(|tags| !tags.is_empty())
                        });
                let tags = items(report, "/extractors")
                    .iter()
                    .filter_map(|reader| reader.get("tags").and_then(Value::as_object));
                let mut tag_count = 0;
                for fields in tags {
                    for (key, value) in fields {
                        if key.ends_with("SourceFile") || key.starts_with("System:") {
                            continue;
                        }
                        tag_count += 1;
                        embedded_path_observed |= protected::contains_path(value);
                    }
                }
                counts.push((Measure::TagsExtracted, tag_count));
                counts.push((
                    Measure::StructureBlocks,
                    items(report, "/structure/blocks").len() as u64,
                ));
                counts.push((
                    Measure::EmbeddedResources,
                    items(report, "/structure/artifacts").len() as u64,
                ));
            }
            ReportKind::Forensic => {
                let findings = items(report, "/findings");
                counts.push((Measure::ForensicFindings, findings.len() as u64));
                counts.push((
                    Measure::RecoverableResources,
                    items(report, "/recovered").len() as u64,
                ));
                if let Some(revisions) = findings
                    .iter()
                    .find(|entry| entry["code"] == "pdfRevisionChain")
                    .and_then(|entry| {
                        entry
                            .pointer("/evidence/revisions")
                            .and_then(Value::as_array)
                    })
                {
                    counts.push((Measure::PdfRevisions, revisions.len() as u64));
                }
                let trailing = findings
                    .iter()
                    .filter(|entry| entry["code"] == "trailingData")
                    .count();
                if trailing > 0 {
                    counts.push((Measure::TrailingByteRegions, trailing as u64));
                }
                let observations = items(report, "/origin");
                download_marker = Some(
                    if observations
                        .iter()
                        .any(|entry| entry["zoneStatus"] == "present")
                    {
                        DownloadMarker::Present
                    } else if !observations.is_empty()
                        && observations
                            .iter()
                            .all(|entry| entry["zoneStatus"] == "absent")
                    {
                        DownloadMarker::Absent
                    } else {
                        DownloadMarker::Unavailable
                    },
                );
            }
            ReportKind::Intelligence => {
                counts.push((Measure::ContentUnits, items(report, "/units").len() as u64));
                counts.push((
                    Measure::AnalysisSignals,
                    items(report, "/signals").len() as u64,
                ));
                if let Some(coverage) = items(report, "/checks")
                    .iter()
                    .find(|check| check["name"].as_str() == Some("PDF pages"))
                    .and_then(|check| check.get("coverage"))
                {
                    for (measure, field) in [
                        (Measure::PagesReported, "totalKnown"),
                        (Measure::PagesVisited, "visited"),
                        (Measure::PagesWithText, "textPages"),
                        (Measure::PageOcrAttempts, "ocrAttempted"),
                        (Measure::PageOcrCompleted, "ocrComplete"),
                    ] {
                        if let Some(count) = coverage[field].as_u64() {
                            counts.push((measure, count));
                        }
                    }
                    let issues = [
                        (Measure::PagesSkippedAtScanLimit, "pageLimitSkipped"),
                        (
                            Measure::PagesMissedAfterReadInterruption,
                            "pageReadInterrupted",
                        ),
                        (Measure::PagesSkippedAtOcrLimit, "ocrSkippedLimit"),
                        (Measure::PagesWithOcrRasterFailure, "ocrRasterFailed"),
                        (Measure::PagesWithoutCompleteOcr, "ocrNoResult"),
                    ];
                    if issues
                        .iter()
                        .all(|(_, field)| coverage.get(*field).is_none())
                        && let Some(count) = coverage["unreadable"].as_u64()
                    {
                        counts.push((Measure::UnreadablePages, count));
                    }
                    for (measure, field) in issues {
                        if let Some(count) = coverage[field].as_u64().filter(|&count| count > 0) {
                            counts.push((measure, count));
                        }
                    }
                    pdf_read_issue = PdfReadIssue::parse(&coverage["readIssue"]);
                }
                if let Some(tracks) = report.pointer("/timeline/tracks").and_then(Value::as_array) {
                    counts.push((Measure::TimelineTracks, tracks.len() as u64));
                    for (measure, field) in [
                        (Measure::FramesExamined, "frames"),
                        (Measure::FramesWithObjectAnalysis, "detectionFrames"),
                        (Measure::FramesWithTextAnalysis, "ocrFrames"),
                        (Measure::AudioWindows, "audioWindows"),
                        (Measure::AnalyzedSpeechWindows, "transcriptWindows"),
                        (Measure::UnavailableSpeechWindows, "unavailableWindows"),
                    ] {
                        let total = tracks
                            .iter()
                            .filter_map(|track| track[field].as_u64())
                            .reduce(u64::saturating_add);
                        if let Some(total) = total {
                            counts.push((measure, total));
                        }
                    }
                    for (measure, field) in [
                        (Measure::DecodedAudioMilliseconds, "decodedMs"),
                        (Measure::AsrAudioMilliseconds, "asrMs"),
                        (Measure::ObservedSilenceMilliseconds, "silenceMs"),
                        (Measure::AsrUnavailableMilliseconds, "unavailableMs"),
                        (Measure::AsrSkippedAtLimitMilliseconds, "skippedLimitMs"),
                    ] {
                        if let Some(total) = tracks
                            .iter()
                            .filter(|track| track["kind"] == "audio")
                            .filter_map(|track| track["speech"][field].as_u64())
                            .reduce(u64::saturating_add)
                        {
                            counts.push((measure, total));
                        }
                    }
                    if let Some(limit) = report
                        .pointer("/timeline/speechLimitMs")
                        .and_then(Value::as_u64)
                    {
                        counts.push((Measure::SpeechLimitMilliseconds, limit));
                    }
                }
            }
        }
        Self {
            schema_version: 1,
            kind,
            coverage,
            readers_reported,
            readers_complete,
            reader_issues: reader_gaps(kind, report),
            structure_issues,
            counts,
            embedded_path_observed,
            download_marker,
            pdf_read_issue,
        }
    }

    pub(super) fn append_rows(&self, number: &str, rows: &mut Vec<[String; 5]>) {
        let mut add = |field: &str, value: String| {
            rows.push([
                number.into(),
                self.kind.label().into(),
                field.into(),
                value,
                "Report".into(),
            ])
        };
        add("Coverage", self.coverage.label().into());
        add("Readers reported", self.readers_reported.to_string());
        add("Readers complete", self.readers_complete.to_string());
        for issue in &self.reader_issues {
            add(
                "Reader issue",
                format!("{} · {}", issue.reader, issue.reason.code()),
            );
        }
        for issue in &self.structure_issues {
            if let Ok(Value::String(code)) = serde_json::to_value(issue) {
                add("Structure issue", format!("{} · {}", code, issue.detail()));
            }
        }
        for (measure, count) in &self.counts {
            add(measure.label(), count.to_string());
        }
        if self.embedded_path_observed {
            add("Embedded path", "Present".into());
        }
        if let Some(marker) = &self.download_marker {
            add("Download marker", marker.label().into());
        }
        if let Some(issue) = &self.pdf_read_issue {
            add("PDF reader issue", issue.label().into());
        }
    }
}

fn items<'a>(report: &'a Value, path: &str) -> &'a [Value] {
    report
        .pointer(path)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

// The detector may incorporate a label reported by an external tool. Emit only
// known public words, even for reports persisted by an older build.
pub(super) fn public_format(value: &str) -> Option<&'static str> {
    let value = match value {
        "Word / DOCX" => "DOCX",
        "Excel / XLSX" => "XLSX",
        _ => value,
    };
    [
        "AAC",
        "Adobe Illustrator / AI",
        "AIFF",
        "Autodesk FBX",
        "AVIF",
        "AVI",
        "Canon RAW / CR2",
        "Canon RAW / CR3",
        "Compressed SVG",
        "CSV",
        "DOCX",
        "DNG",
        "Encapsulated PostScript / EPS",
        "FLAC",
        "Font collection",
        "Fujifilm RAW / RAF",
        "GIF",
        "HEIC",
        "HEIF",
        "JPEG",
        "JSON",
        "Matroska",
        "MPEG Audio",
        "MPEG-4",
        "MPEG-4 Audio",
        "Ogg",
        "OpenDocument Text",
        "OpenEXR",
        "OpenType",
        "PDF",
        "Photoshop",
        "PNG",
        "PPTX",
        "QuickTime / MOV",
        "RAR",
        "RF64",
        "SVG",
        "Text",
        "TIFF",
        "TrueType",
        "TSV",
        "Unknown",
        "USD",
        "USDA",
        "USDC",
        "USDZ",
        "WAV",
        "Web font",
        "Web font 2",
        "WebM",
        "WebP",
        "Windows executable",
        "XLSX",
        "ZIP",
        "7-Zip",
    ]
    .into_iter()
    .find(|candidate| candidate.eq_ignore_ascii_case(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn projection_emits_counts_without_pass_through_fields_or_values() {
        let private = json!({"source":{"sha256":"SECRET_HASH"},"units":[{"text":"SECRET_OCR"}],
            "signals":[{"name":"SECRET_MODEL", "detail":"SECRET_DETAIL"}],"unknown":"SECRET_UNKNOWN",
            "checks":[{"name":"PDF pages","status":"partial","coverage":{"totalKnown":9,"visited":4,"textPages":2,
                "ocrAttempted":1,"ocrComplete":0,"unreadable":1,"ocrRasterFailed":1,"ocrNoResult":0,"ocrSkippedLimit":1,
                "pageLimitSkipped":4,"pageReadInterrupted":1,"readIssue":"readTimeout","extra":"SECRET_COUNT"}},
                {"status":"unavailable"}]});
        let projected = PublicReport::from_private(ReportKind::Intelligence, &private);
        let json = serde_json::to_string(&projected).unwrap();
        assert!(!json.contains("SECRET_"));
        assert!(json.contains("\"coverage\":\"partial\""));
        assert!(json.contains("[\"pagesVisited\",4]"));
        assert!(json.contains("[\"pagesSkippedAtOcrLimit\",1]"));
        assert!(json.contains("[\"pagesWithOcrRasterFailure\",1]"));
        assert!(json.contains("[\"pagesSkippedAtScanLimit\",4]"));
        assert!(json.contains("[\"pagesMissedAfterReadInterruption\",1]"));
        assert!(json.contains("\"pdfReadIssue\":\"readTimeout\""));
        assert!(!json.contains("unreadablePages"));
        assert!(!json.contains("pagesWithoutCompleteOcr"));
    }
}
