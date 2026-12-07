use std::{fs::File, path::Path};

use serde_json::Value;

use super::*;
use crate::project::privacy::evidence::exclude_host_observations;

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
            let group = match kind.as_str() {
                "deep" => "Deep",
                "forensic" => "Forensic",
                _ => "Intelligence",
            };
            let mut report: Value = serde_json::from_slice(&row.get::<_, Vec<u8>>(1)?)?;
            if report.get("automaticProfile").is_some() {
                append_automatic_coverage(output, number, group, &report);
                continue;
            }
            if kind == "deep" {
                exclude_host_observations(&mut report);
            }
            if let Some(fields) = report.as_object() {
                for (key, value) in fields {
                    if kind == "forensic" && key == "pdfLayerImages" {
                        continue;
                    }
                    append_field(output, number, group, key, value);
                }
            }
        }
        Ok(())
    }
}

fn append_automatic_coverage(
    rows: &mut Vec<[String; 5]>,
    number: &str,
    group: &str,
    report: &Value,
) {
    let mut checked = 0;
    let mut complete = 0;
    for scope in ["checks", "extractors", "structure/coverage"] {
        let pointer = format!("/{scope}");
        let Some(readers) = report.pointer(&pointer).and_then(Value::as_array) else {
            continue;
        };
        for reader in readers {
            match reader.get("status").and_then(Value::as_str) {
                Some("notApplicable") | None => {}
                Some("complete" | "empty") => {
                    checked += 1;
                    complete += 1;
                }
                _ => checked += 1,
            }
        }
    }
    let status = if checked == 0 {
        "Unavailable"
    } else if complete == checked {
        "Complete for the reported readers"
    } else {
        "Partial"
    };
    for (field, value) in [
        ("Automatic coverage", status.to_owned()),
        ("Readers reported", checked.to_string()),
        ("Readers complete", complete.to_string()),
    ] {
        append_text(rows, number, group, field, &value);
    }
}

fn append_field(
    rows: &mut Vec<[String; 5]>,
    number: &str,
    group: &str,
    field: &str,
    value: &Value,
) {
    match value {
        Value::Object(fields) if !fields.is_empty() => {
            for (key, value) in fields {
                append_field(rows, number, group, &format!("{field} / {key}"), value);
            }
        }
        Value::Array(items) if !items.is_empty() => {
            for (index, item) in items.iter().enumerate() {
                let label = item
                    .get("title")
                    .or_else(|| item.get("name"))
                    .or_else(|| item.get("tool"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let index = index + 1;
                let field = if label.is_empty() {
                    format!("{field} {index}")
                } else {
                    format!("{field} {index} · {label}")
                };
                // Keep records such as a finding or a transcript segment together in one value.
                let text = item
                    .as_str()
                    .map_or_else(|| item.to_string(), str::to_owned);
                append_text(rows, number, group, &field, &text);
            }
        }
        _ => {
            let text = value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned);
            append_text(rows, number, group, field, &text);
        }
    }
}

fn append_text(
    rows: &mut Vec<[String; 5]>,
    number: &str,
    group: &str,
    field: &str,
    mut text: &str,
) {
    let mut part = 1;
    loop {
        let end = text.floor_char_boundary(4000);
        let (value, remaining) = text.split_at(end);
        let label = if part == 1 && remaining.is_empty() {
            field.to_owned()
        } else {
            format!("{field} · part {part}")
        };
        rows.push([
            number.into(),
            group.into(),
            label,
            value.into(),
            "Report".into(),
        ]);
        if remaining.is_empty() {
            break;
        }
        text = remaining;
        part += 1;
    }
}
