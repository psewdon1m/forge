mod boundaries;
mod comparison;
mod credentials;
mod linkability;
mod pdf_exposure;
mod peers;
mod png_comparison;
mod representations;

use std::time::{Duration, Instant};

use serde_json::{Value as Json, json};

use super::tools::ReaderIssue;
use super::*;
use crate::{local_tool::Scratch, project::privacy::evidence::EvidenceCertainty as Confidence};
use boundaries::{Kind, Layout};
pub(super) use credentials::reader_inputs as credential_readers;
pub(super) use peers::{LinkabilitySource, MAX_PEER_BINDINGS, MAX_PEERS_PER_PURPOSE, PeerPurpose};

const ALGORITHM: &str = "forge.metadata.forensic.v9";
const TAIL_LIMIT: usize = 4 * 1024 * 1024;
const MAX_CANDIDATES: usize = 8;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    content = "id",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum MetadataComparisonSide {
    Current,
    Version(Uuid),
    Thumbnail(String),
    PdfRevision(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicReport {
    algorithm: &'static str,
    result_id: Uuid,
    source_version_id: Uuid,
    file_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_page_tree: Option<pdf_exposure::PageTree>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_catalog_attachments: Option<pdf_exposure::CatalogAttachments>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    linkability_sources: Vec<LinkabilitySource>,
    findings: Vec<Finding>,
    checks: Vec<Check>,
    recovered: Vec<Recovered>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Finding {
    code: &'static str,
    title: &'static str,
    confidence: Confidence,
    source: &'static str,
    evidence: Json,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    name: &'static str,
    status: &'static str,
    detail: std::borrow::Cow<'static, str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<ReaderIssue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Recovered {
    id: String,
    format: &'static str,
    name: String,
    offset: usize,
    bytes: usize,
    sha256: String,
}

impl Recovered {
    fn from_region(context: &str, kind: Kind, name: String, offset: usize, bytes: &[u8]) -> Self {
        let sha256 = digest(bytes);
        Self {
            id: digest(format!("{context}:{offset}:{}:{sha256}", bytes.len()).as_bytes()),
            format: kind.label(),
            name,
            offset,
            bytes: bytes.len(),
            sha256,
        }
    }
}

impl ForensicReport {
    fn new(result_id: Uuid, source_version_id: Uuid) -> Self {
        Self {
            algorithm: ALGORITHM,
            result_id,
            source_version_id,
            file_sha256: None,
            pdf_page_tree: None,
            pdf_catalog_attachments: None,
            linkability_sources: Vec::new(),
            findings: Vec::new(),
            checks: Vec::new(),
            recovered: Vec::new(),
        }
    }

    fn check(
        &mut self,
        name: &'static str,
        status: &'static str,
        detail: impl Into<std::borrow::Cow<'static, str>>,
    ) {
        self.check_with_reason(name, status, detail, None);
    }

    fn check_with_reason(
        &mut self,
        name: &'static str,
        status: &'static str,
        detail: impl Into<std::borrow::Cow<'static, str>>,
        reason: Option<ReaderIssue>,
    ) {
        self.checks.push(Check {
            name,
            status,
            detail: detail.into(),
            reason,
        });
    }

    fn finding(
        &mut self,
        code: &'static str,
        title: &'static str,
        confidence: Confidence,
        source: &'static str,
        evidence: Json,
    ) {
        self.findings.push(Finding {
            code,
            title,
            confidence,
            source,
            evidence,
        });
    }
}

impl Project {
    pub fn metadata_comparison_preview(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        file_sha256: &str,
        side: MetadataComparisonSide,
    ) -> Result<MetadataPreview> {
        let mut file = self.current_metadata_file(target, result, version)?.asset;
        let format = file.format().ok_or(Error::AssetUnavailable)?;
        if format != AssetFormat::Pdf && !is_image(format) {
            return Err(Error::AssetUnavailable);
        }
        let (mut bytes, sha256) = deep::verified_bytes(self, &mut file)?;
        if sha256 != file_sha256 {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "The file changed. Run Forensic again before comparing it.",
            ));
        }
        match side {
            MetadataComparisonSide::Thumbnail(expected) if is_image(format) => {
                let thumbnail = representations::thumbnail_bytes(boundaries::kind(&bytes), &bytes)
                    .ok()
                    .flatten()
                    .filter(|data| digest(data) == expected)
                    .ok_or(Error::AssetUnavailable)?;
                preview::comparison_image(thumbnail.to_vec(), AssetFormat::Jpeg)
            }
            MetadataComparisonSide::PdfRevision(id) if format == AssetFormat::Pdf => {
                let layout = Kind::Pdf.layout(&bytes).ok_or(Error::AssetUnavailable)?;
                let (revisions, _) = pdf_prefixes(&bytes, &format!("{version}:{sha256}"), &layout);
                let revision = revisions
                    .iter()
                    .find(|item| item.id == id)
                    .ok_or(Error::AssetUnavailable)?;
                preview::comparison_pdf(&bytes[..revision.bytes])
            }
            MetadataComparisonSide::Version(id) => {
                let SourceFile::Managed(current) = &file else {
                    return Err(Error::AssetUnavailable);
                };
                let saved: Option<String> = self.connection.query_row(
                    "SELECT previous.metadata FROM asset_versions previous JOIN asset_versions current \
                     ON current.version_id=?1 AND previous.rowid<current.rowid \
                     WHERE previous.version_id=?2 AND json_extract(previous.metadata, '$.assetId')=?3 \
                     AND json_extract(current.metadata, '$.assetId')=?3",
                    params![version.to_string(), id.to_string(), current.asset_id.to_string()],
                    |row| row.get(0),
                ).optional()?;
                let previous: AssetRef =
                    serde_json::from_str(&saved.ok_or(Error::AssetUnavailable)?)?;
                let previous_format = previous.format;
                if (format == AssetFormat::Pdf && previous_format != AssetFormat::Pdf)
                    || (is_image(format) && !is_image(previous_format))
                {
                    return Err(Error::AssetUnavailable);
                }
                bytes.clear();
                SourceSnapshot::copy(
                    self,
                    &mut SourceFile::Managed(previous),
                    &mut bytes,
                    MAX_FILE_BYTES,
                    || Ok(()),
                )?;
                comparison_preview(bytes, previous_format)
            }
            MetadataComparisonSide::Current => comparison_preview(bytes, format),
            _ => Err(Error::AssetUnavailable),
        }
    }

    pub fn metadata_forensic(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
    ) -> Result<ForensicReport> {
        let mut saved = self.current_metadata_file(target, result, version)?;
        let mut report = ForensicReport::new(result, version);
        if saved.asset.bytes() > MAX_FILE_BYTES {
            report.check(
                "Input",
                "limit",
                "The file exceeds the 128 MiB Forensic input limit.",
            );
            credentials::inspect_stream(&mut report, self, &mut saved.asset)?;
            return Ok(report);
        }
        let (bytes, sha256) = deep::verified_bytes(self, &mut saved.asset)?;
        let context = format!("{version}:{sha256}");
        report.file_sha256 = Some(sha256);
        report.check(
            "Input",
            "complete",
            "The inspected bytes match the selected source.",
        );
        let format = details::detect(&bytes[..bytes.len().min(HEADER_LIMIT)], saved.asset.name());
        let mut inspection = Inspection::new(format, String::new());
        details::builtin(&mut inspection, &bytes, true);
        let kind = boundaries::kind(&bytes);
        comparison::check_extension(&mut report, saved.asset.name(), kind);
        scan_layout(&mut report, kind, &bytes, &context);
        representations::compare(&mut report, kind, &bytes);
        if kind == Some(Kind::Pdf) {
            pdf_exposure::inspect(&mut report, saved.asset.name(), &bytes)?;
        }
        if kind == Some(Kind::Png) {
            png_comparison::inspect(&mut report, saved.asset.name(), &bytes)?;
        }
        credentials::inspect(&mut report, &inspection.mime, saved.asset.name(), &bytes)?;
        if matches!(kind, Some(Kind::Pe)) {
            signature(&mut report, saved.asset.name(), &bytes)?;
        }
        let tools = Tools::detect();
        if !tools::uses_exiftool(&inspection.mime) {
            report.check(
                "Metadata conflicts",
                "unsupported",
                "This format is outside the EXIF and XMP comparison.",
            );
        } else if tools.exiftool.is_some() {
            let scratch = Scratch::new(saved.asset.name(), &bytes)?;
            let recorded = deep::exif(&tools, &scratch, &inspection)?;
            comparison::metadata_conflicts(
                &mut report,
                &saved,
                recorded.tags.as_ref(),
                recorded.status,
            );
        } else {
            report.check_with_reason(
                "Metadata conflicts",
                "unavailable",
                "ExifTool is unavailable.",
                Some(ReaderIssue::ToolMissing),
            );
        }
        let records = AnalysisRecords::new(&self.connection, AnalysisKind::Metadata, target);
        let peers = records.result::<Vec<MetadataFile>>(result)?;
        linkability::compare(
            self,
            &mut report,
            &saved.asset,
            kind,
            &bytes,
            &peers,
            &tools,
        );
        comparison::correlate(self, &saved, &bytes, &peers, &mut report)?;
        Ok(report)
    }

    pub fn metadata_export_recovered(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        id: &str,
        destination: &std::path::Path,
    ) -> Result<()> {
        if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(Error::Invalid("Choose a recovered resource"));
        }
        let mut file = self.current_metadata_file(target, result, version)?.asset;
        let (bytes, sha256) = deep::verified_bytes(self, &mut file)?;
        let layout = boundaries::kind(&bytes)
            .and_then(|kind| kind.layout(&bytes))
            .ok_or(Error::AssetUnavailable)?;
        let context = format!("{version}:{sha256}");
        let (mut resources, _) = recover(&bytes, layout.end, &context);
        resources.extend(pdf_prefixes(&bytes, &context, &layout).0);
        let target = resources
            .iter()
            .find(|item| item.id == id)
            .ok_or(Error::AssetUnavailable)?;
        let selected = &bytes[target.offset..target.offset + target.bytes];
        crate::assets::publish_export(destination, |output| {
            use std::io::Write;
            output.write_all(selected)?;
            Ok(())
        })
    }
}

fn comparison_preview(bytes: Vec<u8>, format: AssetFormat) -> Result<MetadataPreview> {
    if format == AssetFormat::Pdf {
        preview::comparison_pdf(&bytes)
    } else {
        preview::comparison_image(bytes, format)
    }
}

fn scan_layout(report: &mut ForensicReport, kind: Option<Kind>, bytes: &[u8], context: &str) {
    let Some(kind) = kind else {
        report.check(
            "Logical file end",
            "unsupported",
            "No logical-end parser is available for this signature.",
        );
        return;
    };
    let Some(layout) = kind.layout(bytes) else {
        report.check(
            "Logical file end",
            "partial",
            "A reliable logical end could not be established within parser limits.",
        );
        return;
    };
    report.check(
        "Logical file end",
        "complete",
        "Validated a format-specific logical end.",
    );
    let mut end = layout.end;
    if kind == Kind::Pdf {
        while bytes.get(end).is_some_and(u8::is_ascii_whitespace) && end - layout.end < 64 {
            end += 1;
        }
    }
    if end < bytes.len() {
        let tail = &bytes[end..];
        report.finding(
            "trailingData",
            "Bytes after the logical file end",
            Confidence::Observed,
            kind.label(),
            json!({
                "offset": end, "bytes": tail.len(), "sha256": digest(tail),
                "allZero": tail.iter().all(|&byte| byte == 0),
            }),
        );
    }
    let (recovered, limited) = recover(bytes, layout.end, context);
    report.recovered = recovered;
    report.check(
        "Residual resource scan",
        if limited { "limit" } else { "complete" },
        "Examines at most 4 MiB and eight structural candidates after the logical end.",
    );
    if kind == Kind::Pdf {
        let (previous, limited) = pdf_prefixes(bytes, context, &layout);
        report.recovered.extend(previous);
        report.check("PDF revision recovery", if limited { "limit" } else { "complete" },
            "Uses the validated cross-reference chain, with up to eight prior revisions and 16 MiB of recovered bytes.");
    }
    fingerprint(report, kind, bytes, &layout);
}

fn pdf_chain(layout: &Layout) -> impl Iterator<Item = &boundaries::PdfRevision> {
    std::iter::successors(layout.revisions.last(), |revision| {
        let previous = revision.previous?;
        layout
            .revisions
            .iter()
            .find(|candidate| candidate.xref == previous)
    })
}

fn pdf_prefixes(bytes: &[u8], context: &str, layout: &Layout) -> (Vec<Recovered>, bool) {
    let mut resources = Vec::new();
    let mut budget = 16 * 1024 * 1024;
    for revision in pdf_chain(layout).skip(1) {
        let end = revision.end;
        let end = if bytes[end..].starts_with(b"\r\n") {
            end + 2
        } else {
            end + usize::from(matches!(bytes.get(end), Some(b'\n' | b'\r')))
        };
        if resources.len() >= MAX_CANDIDATES || end > budget {
            return (resources, true);
        }
        budget -= end;
        resources.push(Recovered::from_region(
            context,
            Kind::Pdf,
            format!("revision-{}.pdf", revision.xref),
            0,
            &bytes[..end],
        ));
    }
    (resources, false)
}

fn fingerprint(report: &mut ForensicReport, kind: Kind, bytes: &[u8], layout: &Layout) {
    if !layout.quantization.is_empty() {
        let mut tables = Vec::new();
        let mut ranges = Vec::new();
        for &(offset, size) in &layout.quantization {
            tables.extend_from_slice(&bytes[offset..offset + size]);
            ranges.push(json!({"offset": offset, "bytes": size}));
        }
        report.finding(
            "jpegQuantization",
            "JPEG quantization fingerprint",
            Confidence::Computed,
            "JPEG DQT",
            json!({"sha256": digest(&tables), "segments": ranges}),
        );
    }
    if !layout.revisions.is_empty() {
        let revisions: Vec<_> = pdf_chain(layout).map(|revision|
            json!({"xrefOffset": revision.xref, "endOffset": revision.end, "previousXrefOffset": revision.previous})
        ).collect();
        report.finding(
            "pdfRevisionChain",
            "PDF cross-reference revision chain",
            Confidence::Observed,
            "PDF startxref /Prev",
            json!({"revisions": revisions}),
        );
    }
    if let Some((offset, size)) = layout.signature {
        report.finding(
            "peCertificateTable",
            "PE certificate table",
            Confidence::Observed,
            "PE security directory",
            json!({"offset": offset, "bytes": size}),
        );
    }
    if !layout.credentials.is_empty() {
        let ranges: Vec<_> = layout
            .credentials
            .iter()
            .map(|&(offset, size)| json!({"offset": offset, "bytes": size}))
            .collect();
        report.finding(
            "credentialsMarker",
            "Content Credentials container marker",
            Confidence::Observed,
            kind.label(),
            json!({"ranges": ranges, "verification": "unverified"}),
        );
    }
}

fn recover(bytes: &[u8], start: usize, context: &str) -> (Vec<Recovered>, bool) {
    let mut resources = Vec::new();
    let tail = &bytes[start..];
    let mut offset = 0;
    let mut attempts = 0;
    let window = &tail[..tail.len().min(TAIL_LIMIT)];
    let deadline = Instant::now() + Duration::from_secs(3);
    while offset < window.len() {
        if attempts >= MAX_CANDIDATES || Instant::now() >= deadline {
            return (resources, true);
        }
        let Some(skip) = window[offset..]
            .iter()
            .position(|byte| matches!(byte, 0xff | 0x89 | b'%' | b'P'))
        else {
            break;
        };
        offset += skip;
        let remaining = &window[offset..];
        if let Some(kind) = boundaries::kind(remaining).filter(|&kind| kind != Kind::Pe) {
            attempts += 1;
            if let Some(layout) = kind.layout(remaining) {
                let absolute = start + offset;
                resources.push(Recovered::from_region(
                    context,
                    kind,
                    format!("recovered-{absolute}.{}", kind.suffix()),
                    absolute,
                    &remaining[..layout.end],
                ));
                offset += layout.end;
                continue;
            }
        }
        offset += 1;
    }
    (resources, window.len() < tail.len())
}

fn signature(report: &mut ForensicReport, name: &str, bytes: &[u8]) -> Result<()> {
    #[cfg(windows)]
    {
        let scratch = Scratch::new(name, bytes)?;
        let status = windows::authenticode(&scratch.file);
        let confidence = if status == "Verified offline" {
            Confidence::Verified
        } else {
            Confidence::Observed
        };
        report.finding(
            "authenticode",
            "Windows Authenticode verification",
            confidence,
            "WinVerifyTrust",
            json!({"status": status, "onlineRevocationChecked": false}),
        );
        report.check(
            "Authenticode",
            "complete",
            "Verification used the Windows trust store and locally cached trust data.",
        );
    }
    #[cfg(not(windows))]
    {
        let _ = (name, bytes);
        report.check(
            "Authenticode",
            "unavailable",
            "The Windows trust verifier is unavailable on this platform.",
        );
    }
    Ok(())
}
