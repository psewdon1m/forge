use std::{collections::BTreeMap, fs::File, path::Path};

use serde_json::{Value, json};

use super::public_projection::{PublicReport, ReportKind};
use super::*;

const REPORT_LIMIT: u64 = 8 * 1024 * 1024;

fn current_report(bytes: &[u8], profile: &str) -> Result<Option<Value>> {
    let mut envelope: Value = serde_json::from_slice(bytes)?;
    if envelope.get("readerProfile").and_then(Value::as_str) != Some(profile) {
        return Ok(None);
    }
    Ok(envelope
        .as_object_mut()
        .and_then(|value| value.remove("report")))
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
        let profiles = Self::metadata_reader_profiles();
        let profile = profiles
            .get(kind)
            .ok_or(Error::Invalid("Choose a Metadata report"))?;
        self.current_metadata_file(target, result, version)?;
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
            let payload =
                serde_json::to_vec(&json!({ "readerProfile": profile, "report": report }))?;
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
            .map(|payload| current_report(&payload, profile))
            .transpose()
            .map(Option::flatten)
    }

    pub(super) fn append_metadata_reports(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        number: &str,
        profiles: &BTreeMap<&str, String>,
        output: &mut Vec<[String; 5]>,
    ) -> Result<()> {
        let mut query = self.connection.prepare(
            "SELECT kind, report FROM metadata_reports WHERE target_id = ?1 AND result_id = ?2 AND version_id = ?3 ORDER BY kind",
        )?;
        let mut reports = query.query(params![
            target.to_string(),
            result.to_string(),
            version.to_string()
        ])?;
        while let Some(row) = reports.next()? {
            let name: String = row.get(0)?;
            let (Some(kind), Some(profile)) =
                (ReportKind::parse(&name), profiles.get(name.as_str()))
            else {
                continue;
            };
            if let Some(report) = current_report(&row.get::<_, Vec<u8>>(1)?, profile)? {
                PublicReport::from_private(kind, &report).append_rows(number, output);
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
