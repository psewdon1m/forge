use std::{
    borrow::Cow,
    time::{Duration, Instant},
};

use roxmltree::{Document, ParsingOptions};

use super::{
    Confidence, ForensicReport, Kind, MetadataFile, PeerPurpose, Project, SourceFile, Tools,
    boundaries, digest, json, peers::PeerScope, representations,
};
use crate::{
    AssetFormat,
    project::{
        analysis::metadata::intelligence::{self, Status, png},
        privacy::jpeg,
    },
};

const THUMBNAIL_CHECK: &str = "Shared EXIF thumbnails";
const XMP_CHECK: &str = "Shared XMP identifiers";
const MEMBERS_CHECK: &str = "Shared container members";
const MEMBER_COMPARISON_TIME: Duration = Duration::from_secs(12);
const XMP_MAX: usize = 256 * 1024;
const XMP_JPEG: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const XMP_EXTENSION: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XMP_MM: &str = "http://ns.adobe.com/xap/1.0/mm/";
const DC: &str = "http://purl.org/dc/elements/1.1/";
const FIELDS: [Field; 4] = [
    Field {
        namespace: XMP_MM,
        local: "DocumentID",
        name: "xmpMM:DocumentID",
    },
    Field {
        namespace: XMP_MM,
        local: "OriginalDocumentID",
        name: "xmpMM:OriginalDocumentID",
    },
    Field {
        namespace: XMP_MM,
        local: "InstanceID",
        name: "xmpMM:InstanceID",
    },
    Field {
        namespace: DC,
        local: "identifier",
        name: "dc:identifier",
    },
];

#[derive(Clone, Copy)]
struct Field {
    namespace: &'static str,
    local: &'static str,
    name: &'static str,
}

struct Identifier {
    field: usize,
    value: String,
}

pub(super) fn compare(
    project: &Project,
    report: &mut ForensicReport,
    selected: &SourceFile,
    kind: Option<Kind>,
    data: &[u8],
    peers: &[MetadataFile],
    tools: &Tools,
) {
    let images = matches!(kind, Some(Kind::Jpeg | Kind::Png));
    if !images && !matches!(kind, Some(Kind::Pdf | Kind::Zip)) {
        return;
    }
    if data.len() as u64 > PeerPurpose::Embedded.file_limit() {
        let checks: &[_] = if images {
            &[THUMBNAIL_CHECK, XMP_CHECK]
        } else {
            &[MEMBERS_CHECK]
        };
        for check in checks {
            report.check(
                check,
                "limit",
                "The source exceeds the linkability input budget.",
            );
        }
        return;
    }
    if images {
        compare_images(
            &PeerScope::new(project, selected, peers),
            report,
            kind,
            data,
        );
    } else {
        let scope = PeerScope::with_timeout(project, selected, peers, MEMBER_COMPARISON_TIME);
        compare_members(&scope, report, data, tools);
    }
}

fn compare_images(
    scope: &PeerScope<'_>,
    report: &mut ForensicReport,
    kind: Option<Kind>,
    data: &[u8],
) {
    let selected_thumbnail = representations::thumbnail_bytes(kind, data).and_then(|bytes| {
        if let Some(bytes) = bytes {
            representations::validate_thumbnail(bytes)?;
        }
        Ok(bytes)
    });
    let selected_ids = identifiers(kind, data, scope.deadline);
    let mut thumbnail = Coverage::from_result(&selected_thumbnail);
    let mut xmp = Coverage::from_result(&selected_ids);
    let selected_thumbnail = selected_thumbnail.ok().flatten();
    let selected_ids = selected_ids.unwrap_or_default();
    if selected_thumbnail.is_none() && selected_ids.is_empty() {
        thumbnail.report(
            report,
            THUMBNAIL_CHECK,
            "No supported EXIF thumbnail was found in the selected bytes.",
        );
        xmp.report(
            report,
            XMP_CHECK,
            "No supported XMP identifier was found in the selected bytes.",
        );
        return;
    }

    let coverage = scope.scan(PeerPurpose::Embedded, report, readable_image, |report, peer, bytes, _| {
        let asset = &peer.asset;
        let candidate_kind = boundaries::kind(bytes);
        if let Some(selected_bytes) = selected_thumbnail {
            match representations::thumbnail_bytes(candidate_kind, bytes) {
                Ok(Some(other)) if selected_bytes == other => report.finding(
                    "sharedEmbeddedThumbnail", "Byte-identical EXIF thumbnail in another file", Confidence::Computed,
                    "Verified EXIF JPEG thumbnail bytes", json!({ "peerVersionId": asset.version_id(),
                        "peerName": asset.name(), "thumbnailSha256": digest(selected_bytes), "thumbnailBytes": selected_bytes.len() }),
                ),
                Ok(_) => {},
                Err(status) => thumbnail.record(status),
            }
        }
        if !selected_ids.is_empty() {
            match identifiers(candidate_kind, bytes, scope.deadline) {
                Ok(other) => {
                    let matches = matching_fields(&selected_ids, &other);
                    if !matches.is_empty() {
                        report.finding(
                            "sharedXmpIdentifier",
                            "Matching XMP identifier in another file",
                            Confidence::Recorded,
                            "Namespace-qualified XMP fields from verified sources",
                            json!({"peerVersionId": asset.version_id(),
                                "peerName": asset.name(), "matchingFields": matches}),
                        );
                    }
                }
                Err(status) => xmp.record(status),
            }
        }
    });
    thumbnail.merge_if(selected_thumbnail.is_some(), coverage);
    xmp.merge_if(!selected_ids.is_empty(), coverage);
    thumbnail.report(
        report,
        THUMBNAIL_CHECK,
        if selected_thumbnail.is_some() {
            "Compared the exact thumbnail bytes against supported files in this Metadata result."
        } else {
            "No supported EXIF thumbnail was found in the selected bytes."
        },
    );
    xmp.report(report, XMP_CHECK, if selected_ids.is_empty() {
        "No supported XMP identifier was found in the selected bytes."
    } else { "Compared document and instance identifier fields in supported files in this Metadata result." });
}

fn compare_members(scope: &PeerScope<'_>, report: &mut ForensicReport, data: &[u8], tools: &Tools) {
    if !scope.has_embedded_peer(report.file_sha256.as_deref(), readable_container) {
        report.check(MEMBERS_CHECK, "complete", "There are no other supported containers with different source bytes in this inspection.");
        return;
    }
    let mut expanded = intelligence::LINKABLE_EXPANDED_BYTES;
    let (selected, status) = intelligence::member_digests(
        scope.selected.name(),
        data,
        tools,
        &mut expanded,
        scope.deadline,
    );
    let mut coverage = Coverage(status);
    if !selected.is_empty() {
        let peers = scope.scan(
            PeerPurpose::Embedded,
            report,
            readable_container,
            |report, peer, bytes, _| {
                let asset = &peer.asset;
                if !matches!(boundaries::kind(bytes), Some(Kind::Pdf | Kind::Zip)) {
                    coverage.record(Status::Partial);
                    return;
                }
                let (candidate, status) = intelligence::member_digests(
                    asset.name(),
                    bytes,
                    tools,
                    &mut expanded,
                    scope.deadline,
                );
                coverage.merge_if(true, status);
                let matches: Vec<_> = selected
                    .iter()
                    .filter_map(|(sha256, members)| {
                        candidate.get(sha256).map(|peer_members| {
                    json!({ "sha256": sha256, "members": members, "peerMembers": peer_members })
                })
                    })
                    .collect();
                if !matches.is_empty() {
                    report.finding(
                        "sharedContainerMember",
                        "Identical embedded content in another file",
                        Confidence::Computed,
                        "SHA-256 of verified, decoded PDF attachments and ZIP members",
                        json!({ "peerVersionId": asset.version_id(), "peerName": asset.name(),
                        "distinctMatches": matches.len(), "matches": matches }),
                    );
                }
            },
        );
        coverage.merge_if(true, peers);
    }
    let detail = if selected.is_empty() {
        "No readable nonempty top-level member was found in the selected source."
    } else {
        "Compared decoded, nonempty top-level PDF attachments and ZIP members in this Metadata result."
    };
    if coverage.0 == Status::Limit {
        report.check(MEMBERS_CHECK, "limit", format!(
            "{detail} Coverage is bounded to {} comparison files, 8 MiB per file, 48 MiB of peer input and a {}-second deadline. Individual members also have decoded-size limits.",
            super::peers::MAX_PEERS_PER_PURPOSE, MEMBER_COMPARISON_TIME.as_secs()
        ));
    } else {
        coverage.report(report, MEMBERS_CHECK, detail);
    }
}

fn readable_container(file: &MetadataFile) -> bool {
    matches!(
        file.asset.format(),
        Some(
            AssetFormat::Pdf
                | AssetFormat::Zip
                | AssetFormat::Docx
                | AssetFormat::Xlsx
                | AssetFormat::Pptx
                | AssetFormat::Odt
        )
    ) || file.inspection.as_ref().is_some_and(|inspection| {
        let mime = inspection.mime.as_str();
        matches!(mime, "application/pdf" | "application/zip")
            || mime.ends_with("+zip")
            || mime.starts_with("application/vnd.openxmlformats-officedocument.")
            || mime.starts_with("application/vnd.oasis.opendocument.")
    })
}

fn readable_image(file: &MetadataFile) -> bool {
    matches!(
        file.asset.format(),
        Some(AssetFormat::Jpeg | AssetFormat::Png)
    ) || file
        .inspection
        .as_ref()
        .is_some_and(|inspection| matches!(inspection.mime.as_str(), "image/jpeg" | "image/png"))
}

struct Coverage(Status);

impl Coverage {
    fn from_result<T>(value: &Result<T, Status>) -> Self {
        Self(value.as_ref().err().copied().unwrap_or(Status::Complete))
    }

    fn merge_if(&mut self, checked: bool, status: Status) {
        if checked && status != Status::Complete {
            self.record(status);
        }
    }

    fn record(&mut self, status: Status) {
        if status == Status::Limit || self.0 == Status::Complete {
            self.0 = if status == Status::Limit {
                Status::Limit
            } else {
                Status::Partial
            };
        }
    }

    fn report(self, report: &mut ForensicReport, check: &'static str, description: &'static str) {
        let (status, detail) = match self.0 {
            Status::Complete => ("complete", description),
            Status::Limit => (
                "limit",
                "The comparison reached an input, expanded-byte, peer, or time budget.",
            ),
            Status::Unsupported => (
                "unsupported",
                "The selected file uses a representation outside this comparison.",
            ),
            _ => (
                "partial",
                "Some source representations could not be verified or read unambiguously.",
            ),
        };
        report.check(check, status, detail);
    }
}

fn identifiers(
    kind: Option<Kind>,
    bytes: &[u8],
    deadline: Instant,
) -> Result<Vec<Identifier>, Status> {
    if Instant::now() >= deadline {
        return Err(Status::Limit);
    }
    let packet = match kind {
        Some(Kind::Jpeg) => jpeg_packet(bytes)?.map(Cow::Borrowed),
        Some(Kind::Png) => png::xmp_packet(bytes, XMP_MAX, deadline)?.map(Cow::Owned),
        _ => return Err(Status::Unsupported),
    };
    let Some(packet) = packet else {
        return Ok(Vec::new());
    };
    let input = std::str::from_utf8(&packet).map_err(|_| Status::Unsupported)?;
    let document = Document::parse_with_options(
        input,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 4096,
        },
    )
    .map_err(|_| Status::Malformed)?;
    let descriptions = document.descendants().filter(|node| {
        node.has_tag_name((RDF, "Description"))
            && node
                .parent()
                .is_some_and(|parent| parent.has_tag_name((RDF, "RDF")))
    });
    let mut values: [Option<String>; FIELDS.len()] = Default::default();
    for description in descriptions {
        for (index, field) in FIELDS.iter().enumerate() {
            let name = (field.namespace, field.local);
            let children = description
                .children()
                .filter(|node| node.has_tag_name(name));
            for value in description.attribute(name).into_iter().map(Some).chain(
                children.map(|child| child.attribute((RDF, "resource")).or_else(|| child.text())),
            ) {
                let value = value.ok_or(Status::Unsupported)?.trim();
                if !(12..=512).contains(&value.len())
                    || value.chars().any(|c| c.is_control() || c.is_whitespace())
                {
                    continue;
                }
                match &values[index] {
                    Some(previous) if previous != value => return Err(Status::Partial),
                    Some(_) => {}
                    None => values[index] = Some(value.to_owned()),
                }
            }
        }
    }
    Ok(values
        .into_iter()
        .enumerate()
        .filter_map(|(field, value)| value.map(|value| Identifier { field, value }))
        .collect())
}

fn jpeg_packet(bytes: &[u8]) -> Result<Option<&[u8]>, Status> {
    let mut result = None;
    let mut ambiguous = false;
    let mut extended = false;
    let end = jpeg::scan(bytes, |segment| {
        if segment.code == 0xe1 {
            extended |= segment.payload.starts_with(XMP_EXTENSION);
            if let Some(payload) = segment.payload.strip_prefix(XMP_JPEG) {
                ambiguous |= result.replace(payload).is_some();
            }
        }
        Some(())
    });
    if end.is_none() {
        return Err(Status::Malformed);
    }
    if ambiguous {
        return Err(Status::Partial);
    }
    if extended {
        return Err(Status::Unsupported);
    }
    Ok(result)
}

fn matching_fields(selected: &[Identifier], candidate: &[Identifier]) -> Vec<serde_json::Value> {
    selected.iter().flat_map(|left| candidate.iter()
        .filter(move |right| (left.field == right.field || left.field < 2 && right.field < 2) && left.value == right.value)
        .map(|right| json!({"selectedField": FIELDS[left.field].name, "peerField": FIELDS[right.field].name})))
        .collect()
}
