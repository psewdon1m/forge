use std::{fs::File, path::Path};

use serde_json::Value;

use super::public_projection::{PublicReport, ReportKind};
use super::*;

const REPORT_LIMIT: u64 = 8 * 1024 * 1024;

impl Project {
    pub fn metadata_report(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        kind: &str,
        staged: Option<&Path>,
    ) -> Result<Option<Value>> {
        if !matches!(kind, "deep" | "forensic" | "intelligence") {
            return Err(Error::Invalid("Choose a Metadata report"));
        }
        self.current_metadata_file(target, result, version)?;
        let (target, result, version) =
            (target.to_string(), result.to_string(), version.to_string());
        if let Some(path) = staged {
            let mut payload = Vec::new();
            File::open(path)?
                .take(REPORT_LIMIT + 1)
                .read_to_end(&mut payload)?;
            if payload.len() as u64 > REPORT_LIMIT {
                return Err(Error::Limit);
            }
            if !serde_json::from_slice::<Value>(&payload)?.is_object() {
                return Err(Error::Invalid("Invalid Metadata report"));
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
            .map(|payload| serde_json::from_slice(&payload).map_err(Into::into))
            .transpose()
    }

    pub(super) fn append_metadata_reports(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        number: &str,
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
            let kind: String = row.get(0)?;
            let Some(kind) = ReportKind::parse(&kind) else {
                continue;
            };
            let report = serde_json::from_slice(&row.get::<_, Vec<u8>>(1)?)?;
            PublicReport::from_private(kind, &report).append_rows(number, output);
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
            .metadata_report(target, result, version, kind, None)?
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
