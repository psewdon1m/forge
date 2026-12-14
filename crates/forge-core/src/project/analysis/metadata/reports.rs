use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    path::Path,
};

use crate::project::privacy::source_snapshot::SourceSnapshot;
use serde_json::Value;

use super::forensic::{LinkabilitySource, MAX_PEER_BINDINGS, MAX_PEERS_PER_PURPOSE, PeerPurpose};
use super::public_projection::{PublicReport, ReportKind};
use super::*;

const REPORT_LIMIT: u64 = 8 * 1024 * 1024;

pub(super) enum ReportRows<'a> {
    Public(&'a mut Vec<[String; 5]>),
    Detailed(&'a mut table::DetailRows),
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReportEnvelope {
    reader_profile: String,
    report: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checked_source: Option<CheckedSource>,
}

#[derive(Deserialize, Serialize)]
struct CheckedSource {
    stamp: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    peers: Vec<CheckedPeer>,
}

#[derive(Deserialize, Serialize)]
struct CheckedPeer {
    asset: SourceFile,
    stamp: Option<String>,
    sha256: String,
}

impl CheckedSource {
    fn verify(
        project: &Project,
        asset: &mut SourceFile,
        target: Uuid,
        result: Uuid,
        kind: ReportKind,
        report: &Value,
    ) -> Result<Self> {
        let change = || {
            Error::Link(
                "SOURCE_CHANGED",
                "The report was read from a different Metadata source version",
            )
        };
        if report_id(report, "resultId") != Some(result)
            || report_id(report, "sourceVersionId") != Some(asset.version_id())
        {
            return Err(change());
        }
        let stamp = file_stamp(project, asset)?;
        match report_sha256(report) {
            Some(expected) => {
                let actual =
                    semantic::copy_verified_media(project, asset, &mut io::sink(), || Ok(()))?;
                if actual != expected {
                    return Err(change());
                }
            }
            None if limit_only(kind, report, asset) => {}
            None => return Err(change()),
        }
        if file_stamp(project, asset)? != stamp {
            return Err(change());
        }
        let peers = if matches!(kind, ReportKind::Forensic) {
            checked_peers(project, target, result, asset.version_id(), report)?
        } else {
            Vec::new()
        };
        Ok(Self { stamp, peers })
    }

    fn matches(&self, project: &Project, asset: &SourceFile, report: &Value) -> bool {
        let matches = match &self.stamp {
            Some(stored) => {
                file_stamp(project, asset).is_ok_and(|live| live.as_ref() == Some(stored))
            }
            None => report_sha256(report).is_none_or(|expected| {
                semantic::copy_verified_media(project, &mut asset.clone(), &mut io::sink(), || {
                    Ok(())
                })
                .is_ok_and(|actual| actual == expected)
            }),
        };
        matches && self.peers.iter().all(|peer| peer.matches(project))
    }
}

impl CheckedPeer {
    fn matches(&self, project: &Project) -> bool {
        match &self.stamp {
            Some(stored) => {
                file_stamp(project, &self.asset).is_ok_and(|live| live.as_ref() == Some(stored))
            }
            None => peer_sha256(project, &mut self.asset.clone(), MAX_FILE_BYTES)
                .is_ok_and(|actual| actual == self.sha256),
        }
    }
}

fn peer_sha256(project: &Project, asset: &mut SourceFile, limit: u64) -> Result<String> {
    SourceSnapshot::copy(project, asset, &mut io::sink(), limit, || Ok(()))
        .map(|identity| identity.sha256)
}

fn checked_peers(
    project: &Project,
    target: Uuid,
    result: Uuid,
    selected: Uuid,
    report: &Value,
) -> Result<Vec<CheckedPeer>> {
    let invalid = || Error::Invalid("Invalid linkability sources");
    let inputs = match report.get("linkabilitySources") {
        Some(inputs) => inputs
            .as_array()
            .filter(|values| values.len() <= MAX_PEER_BINDINGS)
            .ok_or_else(invalid)?
            .as_slice(),
        None => &[],
    };
    if inputs.is_empty() {
        validate_cross_file_findings(report, &BTreeSet::new(), &BTreeMap::new())?;
        return Ok(Vec::new());
    }
    let records = AnalysisRecords::new(&project.connection, AnalysisKind::Metadata, target);
    let files: BTreeMap<_, _> = records
        .result::<Vec<MetadataFile>>(result)?
        .into_iter()
        .map(|entry| (entry.asset.version_id(), entry.asset))
        .collect();
    let mut seen = BTreeSet::new();
    let mut budgets = BTreeMap::new();
    let mut peers = BTreeMap::<Uuid, CheckedPeer>::new();
    let changed = || {
        Error::Link(
            "SOURCE_CHANGED",
            "A file used for cross-file comparison changed during inspection",
        )
    };
    for raw in inputs {
        let input: LinkabilitySource = serde_json::from_value(raw.clone())?;
        if input.version_id == selected || !seen.insert((input.purpose, input.version_id)) {
            return Err(invalid());
        }
        let asset = files.get(&input.version_id).ok_or_else(changed)?;
        let (count, remaining) = budgets
            .entry(input.purpose)
            .or_insert((0, input.purpose.total_bytes()));
        *count += 1;
        *remaining = remaining.checked_sub(asset.bytes()).ok_or(Error::Limit)?;
        if *count > MAX_PEERS_PER_PURPOSE || asset.bytes() > input.purpose.file_limit() {
            return Err(Error::Limit);
        }
        if let Some(existing) = peers.get(&input.version_id) {
            if existing.sha256 != input.sha256 {
                return Err(changed());
            }
            continue;
        }
        let mut asset = asset.clone();
        let stamp = file_stamp(project, &asset).map_err(|_| changed())?;
        let sha256 =
            peer_sha256(project, &mut asset, input.purpose.file_limit()).map_err(|_| changed())?;
        if sha256 != input.sha256 || file_stamp(project, &asset).map_err(|_| changed())? != stamp {
            return Err(changed());
        }
        peers.insert(
            input.version_id,
            CheckedPeer {
                asset,
                stamp,
                sha256,
            },
        );
    }
    validate_cross_file_findings(report, &seen, &peers)?;
    Ok(peers.into_values().collect())
}

fn validate_cross_file_findings(
    report: &Value,
    uses: &BTreeSet<(PeerPurpose, Uuid)>,
    peers: &BTreeMap<Uuid, CheckedPeer>,
) -> Result<()> {
    let invalid = || Error::Invalid("Cross-file finding requires verified source bindings");
    for finding in report
        .get("findings")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (purpose, field) = match finding.get("code").and_then(Value::as_str) {
            Some("exactDuplicate") => (PeerPurpose::ExactDuplicate, "versionId"),
            Some("visuallySimilar") => (PeerPurpose::Visual, "versionId"),
            Some("sharedEmbeddedThumbnail" | "sharedXmpIdentifier" | "sharedContainerMember") => {
                (PeerPurpose::Embedded, "peerVersionId")
            }
            _ => continue,
        };
        let evidence = finding.get("evidence").ok_or_else(invalid)?;
        let version = report_id(evidence, field).ok_or_else(invalid)?;
        if !uses.contains(&(purpose, version)) {
            return Err(invalid());
        }
        if purpose == PeerPurpose::ExactDuplicate {
            let peer = peers.get(&version).ok_or_else(invalid)?;
            let digest = Some(peer.sha256.as_str());
            if digest != report_sha256(report)
                || digest != evidence.get("sha256").and_then(Value::as_str)
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

fn report_id(report: &Value, name: &str) -> Option<Uuid> {
    report.get(name)?.as_str()?.parse().ok()
}

fn report_sha256(report: &Value) -> Option<&str> {
    report.get("fileSha256").and_then(Value::as_str)
}

fn limit_only(kind: ReportKind, report: &Value, asset: &SourceFile) -> bool {
    matches!(kind, ReportKind::Forensic)
        && asset.bytes() > MAX_FILE_BYTES
        && report.get("fileSha256").is_some_and(Value::is_null)
        && ["findings", "recovered"].iter().all(|key| {
            report
                .get(key)
                .and_then(Value::as_array)
                .is_some_and(Vec::is_empty)
        })
        && report
            .get("checks")
            .and_then(Value::as_array)
            .is_some_and(|checks| {
                !checks.is_empty()
                    && checks.iter().all(|item| {
                        matches!(
                            item.get("status").and_then(Value::as_str),
                            Some("limit" | "unavailable" | "unsupported")
                        )
                    })
            })
}

fn file_stamp(project: &Project, asset: &SourceFile) -> Result<Option<String>> {
    #[cfg(windows)]
    {
        let (_, file) = asset.open_for_inspection(project)?;
        let (_, stamp) = crate::directory::fingerprint_archive_member(&file)?;
        Ok(Some(stamp))
    }
    #[cfg(not(windows))]
    {
        let _ = (project, asset);
        Ok(None)
    }
}

fn current_report(
    project: &Project,
    asset: &SourceFile,
    bytes: &[u8],
    profile: &str,
    kind: ReportKind,
) -> Result<Option<Value>> {
    let envelope: ReportEnvelope = serde_json::from_slice(bytes)?;
    if envelope.reader_profile != profile
        || (!matches!(kind, ReportKind::Intelligence)
            && !envelope
                .checked_source
                .as_ref()
                .is_some_and(|source| source.matches(project, asset, &envelope.report)))
    {
        return Ok(None);
    }
    Ok(Some(envelope.report))
}

impl Project {
    pub fn metadata_report(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        kind: &str,
        staged: Option<&Path>,
        expected_readers: Option<&str>,
    ) -> Result<Option<Value>> {
        let report_kind =
            ReportKind::parse(kind).ok_or(Error::Invalid("Choose a Metadata report"))?;
        let profiles = Self::metadata_reader_profiles();
        let profile = profiles
            .get(kind)
            .ok_or(Error::Invalid("Choose a Metadata report"))?;
        let mut asset = self.current_metadata_file(target, result, version)?.asset;
        let selection_target = target;
        let selection_result = result;
        let (target, result, version) =
            (target.to_string(), result.to_string(), version.to_string());
        if let Some(path) = staged {
            if expected_readers.is_some_and(|expected| expected != profile) {
                return Err(Error::Link(
                    "METADATA_READERS_CHANGED",
                    "The local readers changed during inspection",
                ));
            }
            let mut payload = Vec::new();
            File::open(path)?
                .take(REPORT_LIMIT + 1)
                .read_to_end(&mut payload)?;
            if payload.len() as u64 > REPORT_LIMIT {
                return Err(Error::Limit);
            }
            let report: Value = serde_json::from_slice(&payload)?;
            if !report.is_object() {
                return Err(Error::Invalid("Invalid Metadata report"));
            }
            let checked_source = if matches!(report_kind, ReportKind::Intelligence) {
                None
            } else {
                Some(CheckedSource::verify(
                    self,
                    &mut asset,
                    selection_target,
                    selection_result,
                    report_kind,
                    &report,
                )?)
            };
            let payload = serde_json::to_vec(&ReportEnvelope {
                reader_profile: profile.clone(),
                report,
                checked_source,
            })?;
            if payload.len() as u64 > REPORT_LIMIT {
                return Err(Error::Limit);
            }
            let tx = self.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO metadata_reports (target_id, result_id, version_id, kind, report)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (target_id, result_id, version_id, kind) DO UPDATE SET report = excluded.report",
                params![target, result, version, kind, payload],
            )?;
            tx.execute(
                "DELETE FROM metadata_reports WHERE target_id = ?1 AND result_id != ?2",
                params![target, result],
            )?;
            tx.commit()?;
            return Ok(None);
        }
        self.connection
            .query_row(
                "SELECT report FROM metadata_reports WHERE target_id = ?1 AND result_id = ?2 AND version_id = ?3 AND kind = ?4",
                params![target, result, version, kind],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .optional()?
            .map(|payload| current_report(self, &asset, &payload, profile, report_kind))
            .transpose()
            .map(Option::flatten)
    }

    pub(super) fn append_metadata_reports(
        &self,
        target: Uuid,
        result: Uuid,
        asset: &SourceFile,
        number: &str,
        profiles: &BTreeMap<&str, String>,
        mut output: ReportRows<'_>,
    ) -> Result<()> {
        let mut query = self.connection.prepare(
            "SELECT kind, report FROM metadata_reports WHERE target_id = ?1 AND result_id = ?2 AND version_id = ?3 ORDER BY kind",
        )?;
        let mut reports = query.query(params![
            target.to_string(),
            result.to_string(),
            asset.version_id().to_string()
        ])?;
        while let Some(row) = reports.next()? {
            let name: String = row.get(0)?;
            let (Some(kind), Some(profile)) =
                (ReportKind::parse(&name), profiles.get(name.as_str()))
            else {
                continue;
            };
            if let Some(report) =
                current_report(self, asset, &row.get::<_, Vec<u8>>(1)?, profile, kind)?
            {
                match &mut output {
                    ReportRows::Public(rows) => {
                        PublicReport::from_private(kind, &report).append_rows(number, rows);
                    }
                    ReportRows::Detailed(rows) => rows.report(number, kind.label(), &report)?,
                }
            }
        }
        Ok(())
    }
    pub fn metadata_public_report(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        kind: &str,
    ) -> Result<Value> {
        let report = self
            .metadata_report(target, result, version, kind, None, None)?
            .ok_or(Error::Link(
                "METADATA_REPORT_REQUIRED",
                "Read the current inspection report before exporting its summary",
            ))?;
        let kind = ReportKind::parse(kind).ok_or(Error::Invalid("Choose a Metadata report"))?;
        let public = PublicReport::from_private(kind, &report);
        let mut rows = Vec::new();
        public.append_rows("", &mut rows);
        crate::project::privacy::public_report::check_fields(
            rows.iter().flatten().map(String::as_str),
        )?;
        Ok(serde_json::to_value(public)?)
    }
}
