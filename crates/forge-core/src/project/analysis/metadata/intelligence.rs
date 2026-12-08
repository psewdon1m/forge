mod containers;
pub(super) mod exr;
pub(super) mod heif;
mod issues;
mod models;
mod photoshop;
pub(super) mod png;
mod structures;
pub(super) mod webp;

pub(super) use issues::StructureIssue;

use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    MetadataFile, details,
    protected::{self, Protection},
    tools::{ReaderIssue, Tools},
};
use crate::{
    Error, Result,
    project::privacy::evidence::{EvidenceCertainty, EvidenceSourceClass},
};

const MAX_BLOCKS: usize = 128;
const MAX_OBSERVATIONS: usize = 512;
const MAX_ARTIFACTS: usize = 192;
const MAX_EXPANDED: usize = 12 * 1024 * 1024;
const MAX_MEMBER: usize = 4 * 1024 * 1024;
const MAX_DEPTH: usize = 3;
const DEADLINE: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Intelligence {
    version: u32,
    pub observations: Vec<Observation>,
    pub blocks: Vec<Block>,
    pub artifacts: Vec<Artifact>,
    pub relationships: Vec<Relationship>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<StructureResource>,
    pub diagnostics: Vec<Diagnostic>,
    pub coverage: Vec<Coverage>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    file: String,
    group: String,
    property: String,
    value: Value,
    data_type: ValueType,
    pub evidence: Evidence,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum ValueType {
    Boolean,
    Number,
    Text,
    List,
    Object,
    Null,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Evidence {
    pub analyzer: String,
    pub key: String,
    acquisition: Acquisition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_class: Option<EvidenceSourceClass>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    certainty: Option<EvidenceCertainty>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protection: Option<Protection>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Acquisition {
    Parsed,
    Computed,
    Extracted,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Block {
    file: String,
    kind: String,
    offset: u64,
    bytes: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Artifact {
    pub id: String,
    pub name: String,
    bytes: Option<u64>,
    sha256: Option<String>,
    status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<StructureIssue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Relationship {
    from: String,
    to: String,
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    role: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StructureResource {
    id: String,
    name: String,
    kind: String,
    offset: usize,
    bytes: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    visible: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Diagnostic {
    file: String,
    analyzer: String,
    status: Status,
    message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<StructureIssue>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Complete,
    Partial,
    Malformed,
    Encrypted,
    Limit,
    Unavailable,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Coverage {
    file: String,
    analyzer: String,
    status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<ReaderIssue>,
}

impl Intelligence {
    pub(super) fn new() -> Self {
        Self {
            version: 1,
            ..Self::default()
        }
    }

    pub(super) fn protect_paths(&mut self) {
        for observation in &mut self.observations {
            let value = protected::hide_value(&mut observation.value);
            let key = protected::hide_text(&mut observation.evidence.key);
            let property = protected::hide_text(&mut observation.property);
            protected::hide_text(&mut observation.group);
            observation.evidence.protection = value
                .or(key)
                .or(property)
                .or(observation.evidence.protection);
        }
        for block in &mut self.blocks {
            protected::hide_text(&mut block.kind);
        }
        for artifact in &mut self.artifacts {
            protected::hide_text(&mut artifact.name);
        }
        for diagnostic in &mut self.diagnostics {
            protected::hide_text(&mut diagnostic.message);
        }
    }

    pub(super) fn diagnostic(&mut self, file: &str, analyzer: &str, status: Status, message: &str) {
        self.add_diagnostic(file, analyzer, status, message, None);
    }

    pub(super) fn structure_issue(&mut self, file: &str, analyzer: &str, reason: StructureIssue) {
        self.add_diagnostic(
            file,
            analyzer,
            reason.status(),
            reason.detail(),
            Some(reason),
        );
    }

    fn add_diagnostic(
        &mut self,
        file: &str,
        analyzer: &str,
        status: Status,
        message: &str,
        reason: Option<StructureIssue>,
    ) {
        if self.diagnostics.len() < MAX_BLOCKS {
            self.diagnostics.push(Diagnostic {
                file: file.into(),
                analyzer: analyzer.into(),
                status,
                message: message.into(),
                reason,
            });
        }
    }

    pub(super) fn coverage(&mut self, file: &str, analyzer: &str, status: Status) {
        self.coverage_with_reason(file, analyzer, status, None);
    }

    pub(super) fn coverage_with_reason(
        &mut self,
        file: &str,
        analyzer: &str,
        status: Status,
        reason: Option<ReaderIssue>,
    ) {
        if self.coverage.len() < 2 * MAX_ARTIFACTS {
            self.coverage.push(Coverage {
                file: file.into(),
                analyzer: analyzer.into(),
                status,
                reason,
            });
        }
    }

    fn observe(
        &mut self,
        file: &str,
        group: &str,
        property: impl Into<String>,
        value: Value,
        evidence: Evidence,
    ) {
        if self.observations.len() < MAX_OBSERVATIONS {
            let data_type = match &value {
                Value::Bool(_) => ValueType::Boolean,
                Value::Number(_) => ValueType::Number,
                Value::String(_) => ValueType::Text,
                Value::Array(_) => ValueType::List,
                Value::Object(_) => ValueType::Object,
                Value::Null => ValueType::Null,
            };
            self.observations.push(Observation {
                file: file.into(),
                group: group.into(),
                property: property.into(),
                value,
                data_type,
                evidence,
            });
        } else if self.observations.len() == MAX_OBSERVATIONS {
            self.observation_limit(file);
        }
    }

    fn observation_limit(&mut self, file: &str) {
        if !self
            .diagnostics
            .iter()
            .any(|entry| entry.analyzer == "Observation budget")
        {
            self.diagnostic(
                file,
                "Observation budget",
                Status::Limit,
                "The observation limit was reached.",
            );
        }
    }

    pub(super) fn fact(&mut self, file: &str, analyzer: &str, property: &str, value: Value) {
        self.observe(
            file,
            analyzer,
            property,
            value,
            Evidence {
                analyzer: analyzer.into(),
                key: property.into(),
                acquisition: Acquisition::Parsed,
                source_class: Some(EvidenceSourceClass::SourceBytes),
                certainty: Some(EvidenceCertainty::Observed),
                protection: None,
            },
        );
    }

    #[cfg(windows)]
    pub(super) fn host_fact(&mut self, file: &str, analyzer: &str, property: &str, value: Value) {
        self.observe(
            file,
            analyzer,
            property,
            value,
            Evidence {
                analyzer: analyzer.into(),
                key: property.into(),
                acquisition: Acquisition::Parsed,
                source_class: Some(EvidenceSourceClass::HostObservation),
                certainty: Some(EvidenceCertainty::Observed),
                protection: None,
            },
        );
    }

    pub(super) fn metric(&mut self, file: &str, analyzer: &str, property: &str, value: Value) {
        self.observe(
            file,
            analyzer,
            property,
            value,
            Evidence {
                analyzer: analyzer.into(),
                key: property.into(),
                acquisition: Acquisition::Computed,
                source_class: Some(EvidenceSourceClass::SourceDerived),
                certainty: Some(EvidenceCertainty::Computed),
                protection: None,
            },
        );
    }

    pub(super) fn block(&mut self, file: &str, kind: &str, offset: usize, bytes: usize) -> bool {
        if self.blocks.len() >= MAX_BLOCKS {
            return false;
        }
        self.blocks.push(Block {
            file: file.into(),
            kind: kind.chars().take(160).collect(),
            offset: offset as u64,
            bytes: bytes as u64,
        });
        true
    }

    pub(super) fn standard_fields(&mut self, file: &MetadataFile) {
        if let Some(inspection) = &file.inspection {
            for field in &inspection.fields {
                if field.origin == details::Origin::Filesystem {
                    continue;
                }
                let (source_class, certainty, acquisition) =
                    if field.origin == details::Origin::Derived {
                        (
                            EvidenceSourceClass::SourceDerived,
                            EvidenceCertainty::Computed,
                            Acquisition::Computed,
                        )
                    } else {
                        (
                            EvidenceSourceClass::SourceBytes,
                            EvidenceCertainty::Observed,
                            Acquisition::Parsed,
                        )
                    };
                let (analyzer, key, acquisition) = field.source_tag.as_deref().map_or(
                    ("Metadata Inspector", field.label.as_str(), acquisition),
                    |tag| ("ExifTool", tag, Acquisition::Extracted),
                );
                let evidence = Evidence {
                    analyzer: analyzer.into(),
                    key: key.into(),
                    acquisition,
                    source_class: Some(source_class),
                    certainty: Some(certainty),
                    protection: field.protection,
                };
                self.observe(
                    "root",
                    &field.group,
                    &field.label,
                    Value::String(field.value.clone()),
                    evidence,
                );
            }
        }
        if let Some(issue) = &file.issue {
            self.diagnostic("root", "Metadata Inspector", Status::Partial, issue);
        }
    }

    pub(super) fn raw_tags(&mut self, analyzer: &str, tags: &Value) {
        let Some(tags) = tags.as_object() else { return };
        for (key, value) in tags {
            if analyzer == "FFprobe" {
                self.metric(
                    "root",
                    analyzer,
                    key,
                    if value.is_array() {
                        json!({ "entries": value.as_array().map(Vec::len).unwrap_or_default() })
                    } else {
                        summarized(value)
                    },
                );
                continue;
            }
            let leaf = key.rsplit(':').next().unwrap_or(key);
            let property = match leaf {
                "Artist" | "Creator" | "Author" => "creator",
                "DocumentID" | "InstanceID" | "OriginalDocumentID" => leaf,
                "ISO" => "sensitivity",
                "DateTimeOriginal" => "captureTime",
                _ => leaf,
            };
            self.observe(
                "root",
                "Embedded tags",
                property,
                summarized(value),
                Evidence {
                    analyzer: analyzer.into(),
                    key: key.clone(),
                    acquisition: Acquisition::Extracted,
                    source_class: Some(
                        if matches!(key.split(':').next(), Some("Composite" | "File")) {
                            EvidenceSourceClass::SourceDerived
                        } else {
                            EvidenceSourceClass::SourceBytes
                        },
                    ),
                    certainty: Some(EvidenceCertainty::Observed),
                    protection: None,
                },
            );
        }
    }

    pub(super) fn frame_metrics(&mut self, frames: &[Value]) {
        const ANALYZER: &str = "FFprobe frame sample";
        let timestamps: Vec<_> = frames
            .iter()
            .filter_map(|frame| {
                frame
                    .get("best_effort_timestamp_time")?
                    .as_str()?
                    .parse::<f64>()
                    .ok()
            })
            .filter(|ts| ts.is_finite())
            .collect();
        let intervals: Vec<_> = timestamps
            .windows(2)
            .map(|pair| pair[1] - pair[0])
            .filter(|interval| *interval > 0.0)
            .collect();
        let keyframes = frames
            .iter()
            .filter(|frame| frame.get("key_frame").and_then(Value::as_u64) == Some(1))
            .count();
        self.metric("root", ANALYZER, "Sampled frames", json!(frames.len()));
        self.metric("root", ANALYZER, "Key frames in sample", json!(keyframes));
        if !intervals.is_empty() {
            let minimum = intervals.iter().copied().fold(f64::INFINITY, f64::min);
            let maximum = intervals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            self.metric(
                "root",
                ANALYZER,
                "Frame interval range (seconds, sample)",
                json!([minimum, maximum]),
            );
        }
    }
}

fn summarized(value: &Value) -> Value {
    match value {
        Value::String(text) if text.len() > 512 => json!({
            "preview": text.chars().take(160).collect::<String>(), "bytes": text.len()
        }),
        Value::Array(items) if items.len() > 16 => json!({ "entries": items.len() }),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| match item {
                    Value::Array(nested) => json!({ "entries": nested.len() }),
                    _ => summarized(item),
                })
                .collect(),
        ),
        Value::Object(items) => json!({ "fields": items.len() }),
        _ => value.clone(),
    }
}

fn suffix(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub(super) fn analyze(
    name: &str,
    bytes: &[u8],
    tools: &Tools,
    source: &str,
    report: &mut Intelligence,
) -> Result<()> {
    Walk {
        report,
        tools,
        source,
        deadline: Instant::now() + DEADLINE,
        remaining: MAX_EXPANDED,
        wanted: None,
        found: None,
    }
    .walk("root", name, bytes, 0)?;
    resolve_dependencies(report);
    Ok(())
}

pub(super) const LINKABLE_EXPANDED_BYTES: usize = MAX_EXPANDED;

pub(super) fn member_digests(
    name: &str,
    bytes: &[u8],
    tools: &Tools,
    remaining: &mut usize,
    deadline: Instant,
) -> (BTreeMap<String, Vec<String>>, Status) {
    let mut digests = BTreeMap::<String, Vec<String>>::new();
    let mut members = match containers::members(tools, name, bytes, deadline) {
        Ok(Some(members)) => members,
        Ok(None) => return (digests, Status::Unsupported),
        Err(_) => return (digests, Status::Unavailable),
    };
    let mut status = members.status;
    for member in members.take_entries() {
        if Instant::now() >= deadline || *remaining == 0 {
            return (digests, Status::Limit);
        }
        if member.status != Status::Complete {
            if member.status == Status::Limit || status == Status::Complete {
                status = member.status;
            }
            continue;
        }
        let cap = (*remaining).min(MAX_MEMBER);
        if member.bytes.is_some_and(|declared| declared > cap as u64) {
            status = Status::Limit;
            continue;
        }
        let cap = member.bytes.map_or(cap, |declared| declared as usize);
        match members.read(tools, &member, cap, deadline) {
            Ok(Ok(bytes)) => {
                *remaining -= bytes.len();
                if !bytes.is_empty() {
                    digests
                        .entry(super::digest(&bytes))
                        .or_default()
                        .push(member.name);
                }
            }
            failure => {
                *remaining -= cap;
                let issue_status = match failure {
                    Ok(Err(issue)) => issue.status(),
                    _ => Status::Unavailable,
                };
                if issue_status == Status::Limit || status == Status::Complete {
                    status = issue_status;
                }
            }
        }
    }
    (digests, status)
}

fn resolve_dependencies(report: &mut Intelligence) {
    let paths: HashMap<_, _> = report
        .artifacts
        .iter()
        .map(|item| {
            (
                item.id.as_str(),
                (item.name.replace('\\', "/"), item.status),
            )
        })
        .collect();
    let mut members = HashMap::new();
    let mut parents = HashMap::new();
    for link in &report.relationships {
        if link.kind == "contains"
            && let Some((name, _)) = paths.get(link.to.as_str())
        {
            let key = (link.from.as_str(), name.as_str());
            members
                .entry(key)
                .and_modify(|item| *item = None)
                .or_insert(Some(link.to.as_str()));
            parents.insert(link.to.as_str(), link.from.as_str());
        }
    }
    let mut resolutions = Vec::new();
    for item in report
        .observations
        .iter()
        .filter(|item| item.property == "Declared dependency")
    {
        let Some(path) = item.value.as_str() else {
            continue;
        };
        let relative = path.replace('\\', "/");
        let inside = containers::safe_member_name(&relative);
        let parent = parents.get(item.file.as_str()).copied();
        let directory = paths
            .get(item.file.as_str())
            .and_then(|(name, _)| name.rsplit_once('/'))
            .map_or("", |(directory, _)| directory);
        let candidate = if directory.is_empty() {
            relative
        } else {
            format!("{directory}/{relative}")
        };
        let matched = parent
            .filter(|_| inside)
            .and_then(|parent| members.get(&(parent, candidate.as_str())))
            .copied()
            .flatten();
        let status = match matched {
            Some(id) if paths[id].1 == Status::Complete => "resolved",
            Some(_) => "entry unavailable",
            None if inside && parent.is_some() => "unresolved in container",
            None => "external reference",
        };
        resolutions.push((
            item.file.clone(),
            item.group.clone(),
            json!({
                "path": path, "status": status, "targetId": matched,
            }),
            matched.map(str::to_owned),
        ));
    }
    for (from, analyzer, value, target) in resolutions {
        report.fact(&from, &analyzer, "Dependency resolution", value);
        if let Some(to) = target {
            report.relationships.push(Relationship {
                from,
                to,
                kind: "references".into(),
                role: None,
            });
        }
    }
}

pub(super) fn extract(
    name: &str,
    bytes: &[u8],
    tools: &Tools,
    source: &str,
    wanted: &str,
) -> Result<Vec<u8>> {
    if wanted.len() != 64 || !wanted.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        return Err(Error::Invalid("Choose an embedded asset"));
    }
    let mut report = Intelligence::new();
    let mut walk = Walk {
        report: &mut report,
        tools,
        source,
        deadline: Instant::now() + DEADLINE,
        remaining: MAX_EXPANDED,
        wanted: Some(wanted),
        found: None,
    };
    walk.walk("root", name, bytes, 0)?;
    walk.found.ok_or(Error::AssetUnavailable)
}

struct Walk<'a> {
    report: &'a mut Intelligence,
    tools: &'a Tools,
    source: &'a str,
    deadline: Instant,
    remaining: usize,
    wanted: Option<&'a str>,
    found: Option<Vec<u8>>,
}

impl Walk<'_> {
    fn walk(&mut self, id: &str, name: &str, bytes: &[u8], depth: usize) -> Result<()> {
        if self.found.is_some() {
            return Ok(());
        }
        if Instant::now() >= self.deadline {
            self.report
                .structure_issue(id, "Structure", StructureIssue::InspectionTimeout);
            return Ok(());
        }
        let members = if bytes.starts_with(png::SIGNATURE) {
            let budget = if depth < MAX_DEPTH { self.remaining } else { 0 };
            let (members, can_render) = png::inspect(self.report, id, bytes, budget, self.deadline);
            if id == "root" && self.wanted.is_none() && can_render && Instant::now() < self.deadline
            {
                structures::image_metrics(self.report, name, bytes);
            }
            Some(members)
        } else if bytes.starts_with(b"8BPS") {
            Some(photoshop::inspect(self.report, id, bytes, self.deadline))
        } else if bytes.starts_with(exr::SIGNATURE) {
            let budget = if depth < MAX_DEPTH { self.remaining } else { 0 };
            Some(exr::inspect(self.report, id, bytes, budget, self.deadline))
        } else if webp::recognized(bytes) {
            Some(webp::inspect(self.report, id, bytes, self.deadline))
        } else if heif::recognized(bytes) {
            let extension = suffix(name);
            structures::inspect(self.report, id, name, &extension, bytes);
            Some(heif::inspect(self.report, id, bytes, self.deadline))
        } else {
            let extension = suffix(name);
            structures::inspect(self.report, id, name, &extension, bytes);
            models::inspect(self.report, id, &extension, bytes);
            containers::members(self.tools, name, bytes, self.deadline)?
        };
        let Some(mut members) = members else {
            return Ok(());
        };
        let analyzer = members.name;
        self.report.coverage(id, analyzer, members.status);
        if let Some(reason) = members.issue {
            self.report.diagnostic(id, analyzer, members.status, reason);
        }
        for reason in &members.reasons {
            self.report.structure_issue(id, analyzer, *reason);
        }
        for (property, value) in std::mem::take(&mut members.facts) {
            self.report.fact(id, analyzer, &property, value);
        }
        let mut partial = false;
        for member in members.take_entries() {
            let stop = if Instant::now() >= self.deadline {
                Some(StructureIssue::InspectionTimeout)
            } else if self.report.artifacts.len() >= MAX_ARTIFACTS {
                Some(StructureIssue::ArtifactCountLimit)
            } else {
                None
            };
            if let Some(reason) = stop {
                self.report.structure_issue(id, analyzer, reason);
                partial = true;
                break;
            }
            let artifact_id = super::digest(
                format!("{}:{id}:{}:{}", self.source, member.index, member.name).as_bytes(),
            );
            let mut reason = member.reason;
            let mut data = None;
            if member.status == Status::Complete {
                if let Some(limit) = self.member_limit(member.bytes, depth) {
                    reason = Some(limit);
                } else {
                    match members.read(
                        self.tools,
                        &member,
                        self.remaining.min(MAX_MEMBER),
                        self.deadline,
                    )? {
                        Ok(bytes) => {
                            self.remaining -= bytes.len();
                            data = Some(bytes);
                        }
                        Err(issue) => reason = Some(issue),
                    }
                }
            }
            let status = reason.map_or(member.status, StructureIssue::status);
            partial |= status != Status::Complete;
            self.report.relationships.push(Relationship {
                from: id.into(),
                to: artifact_id.clone(),
                kind: "contains".into(),
                role: None,
            });
            self.report.artifacts.push(Artifact {
                id: artifact_id.clone(),
                name: member.name.clone(),
                bytes: member.bytes,
                sha256: data.as_ref().map(|bytes| super::digest(bytes)),
                status,
                reason,
                detail: reason.map(|issue| issue.detail().into()),
            });
            for from in members
                .references
                .remove(&member.index)
                .into_iter()
                .flatten()
            {
                self.report.relationships.push(Relationship {
                    from,
                    to: artifact_id.clone(),
                    kind: "references".into(),
                    role: None,
                });
            }
            if let Some(issue) = reason {
                self.report.structure_issue(&artifact_id, analyzer, issue);
            }
            if let Some(data) = data {
                if self.wanted == Some(artifact_id.as_str()) {
                    self.found = Some(data);
                    break;
                }
                if self.wanted.is_none() {
                    let mut embedded = details::Inspection::new(
                        details::detect(&data, &member.name),
                        String::new(),
                    );
                    details::builtin(&mut embedded, &data, true);
                    self.report
                        .fact(&artifact_id, "Identity", "Format", json!(embedded.format));
                    for field in &embedded.fields {
                        self.report.fact(
                            &artifact_id,
                            &field.group,
                            &field.label,
                            json!(field.value),
                        );
                    }
                    self.enrich_embedded(&artifact_id, &member.name, &data, &mut embedded)?;
                }
                self.walk(&artifact_id, &member.name, &data, depth + 1)?;
            }
            if self.found.is_some() {
                break;
            }
        }
        self.report.coverage(
            id,
            "Recursive extraction",
            if partial {
                Status::Partial
            } else {
                members.status
            },
        );
        Ok(())
    }

    fn member_limit(&self, declared: Option<u64>, depth: usize) -> Option<StructureIssue> {
        if depth >= MAX_DEPTH {
            Some(StructureIssue::NestedDepthLimit)
        } else if declared.is_some_and(|bytes| bytes > MAX_MEMBER as u64) {
            Some(StructureIssue::MemberByteLimit)
        } else if self.remaining == 0 || declared.is_some_and(|bytes| bytes > self.remaining as u64)
        {
            Some(StructureIssue::TotalExpandedByteLimit)
        } else {
            None
        }
    }

    fn enrich_embedded(
        &mut self,
        id: &str,
        name: &str,
        data: &[u8],
        inspection: &mut details::Inspection,
    ) -> Result<()> {
        if !inspection.mime.starts_with("image/")
            || self.deadline.saturating_duration_since(Instant::now()) < Duration::from_secs(1)
        {
            return Ok(());
        }
        let start = inspection.fields.len();
        let issue = self
            .tools
            .enrich_image(inspection, name, data, self.deadline)?;
        for field in &inspection.fields[start..] {
            let evidence = Evidence {
                analyzer: "ExifTool".into(),
                key: field
                    .source_tag
                    .clone()
                    .unwrap_or_else(|| field.label.clone()),
                acquisition: Acquisition::Extracted,
                source_class: Some(if field.origin == details::Origin::Derived {
                    EvidenceSourceClass::SourceDerived
                } else {
                    EvidenceSourceClass::SourceBytes
                }),
                certainty: Some(EvidenceCertainty::Observed),
                protection: field.protection,
            };
            self.report
                .observe(id, &field.group, &field.label, json!(field.value), evidence);
        }
        let status = if issue {
            Status::Partial
        } else {
            Status::Complete
        };
        self.report.coverage(id, "Image metadata", status);
        Ok(())
    }
}
