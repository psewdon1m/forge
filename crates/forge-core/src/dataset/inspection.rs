use super::{ColumnKind, MAX_ROWS, Row, Workbook};
use crate::{Error, Result, link_report::Detail};
use serde_json::Value;
use uuid::Uuid;

// Each list has a fixed, ordered schema. Only typed, validated public details reach this projection.
const SHEETS: &[(&str, &str, &[&str])] = &[
    (
        "Inspection details",
        "",
        &[
            "source",
            "scheme",
            "port",
            "expected",
            "finalHost",
            "status",
            "mime",
            "sensitive",
            "fragment",
            "queryCount",
            "targets",
            "object",
            "mismatch",
            "warnings",
            "file",
            "blocked",
        ],
    ),
    (
        "Inspection coverage",
        "coverage",
        &["stage", "state", "count", "omitted", "reason"],
    ),
    (
        "Inspection findings",
        "findings",
        &["category", "confidence", "level", "code", "events"],
    ),
    (
        "Inspection network",
        "network",
        &[
            "id",
            "request",
            "hop",
            "host",
            "type",
            "method",
            "blocked",
            "reason",
            "transport",
            "initiator",
            "sent",
            "responded",
            "status",
            "cached",
            "relation",
            "source",
            "field",
            "match",
            "elapsed",
            "error",
        ],
    ),
    (
        "Inspection redirects",
        "redirects",
        &["id", "host", "blocked", "committed", "status", "kind"],
    ),
    (
        "Inspection page",
        "page",
        &[
            "forms",
            "fields",
            "scripts",
            "frames",
            "links",
            "passwords",
            "codes",
            "downloads",
            "images",
            "actionHosts",
            "foreignPassword",
            "insecureForm",
            "impersonation",
            "command",
            "documentation",
            "scare",
            "refresh",
            "unique",
            "hosts",
        ],
    ),
    (
        "Inspection snapshots",
        "page.snapshots",
        &[
            "ms",
            "forms",
            "passwords",
            "codes",
            "links",
            "frames",
            "readFrames",
        ],
    ),
    (
        "Inspection actions",
        "page.actions",
        &[
            "host", "role", "file", "target", "download", "count", "first",
        ],
    ),
    (
        "Inspection QR",
        "qr",
        &["sameObject", "sameUrl", "count", "hosts"],
    ),
    (
        "Inspection catalog",
        "catalog",
        &[
            "matches",
            "identityConflict",
            "version",
            "fileId",
            "size",
            "matchPatterns",
            "apiPermissionNames",
            "broadScope",
            "declaredNone",
            "publicObjectMatch",
        ],
    ),
    (
        "Inspection repository",
        "repository",
        &[
            "files",
            "hooks",
            "commands",
            "links",
            "codeLinks",
            "fork",
            "archive",
            "partial",
        ],
    ),
];

fn cell(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Array(items) => items.iter().map(cell).collect::<Vec<_>>().join(", "),
        _ => value.to_string(),
    }
}

impl Workbook {
    pub(crate) fn append_inspection_details(&mut self, details: Vec<Detail>) -> Result<()> {
        let inputs = details
            .into_iter()
            .map(serde_json::to_value)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for &(name, path, fields) in SHEETS {
            let mut rows = Vec::new();
            for (index, input) in inputs.iter().enumerate() {
                let mut group = input;
                if !path.is_empty() {
                    for part in path.split('.') {
                        group = &group[part];
                    }
                }
                if group.is_null() {
                    continue;
                }
                let items = group
                    .as_array()
                    .map_or_else(|| std::slice::from_ref(group), Vec::as_slice);
                for item in items {
                    let mut cells = vec![cell(&input["runId"]), (index + 1).to_string()];
                    for &field in fields {
                        let value = item
                            .get(field)
                            .ok_or(Error::Invalid("Missing Link Inspection column"))?;
                        cells.push(cell(value));
                    }
                    rows.push(Row {
                        id: Uuid::from_u128(rows.len() as u128 + 1),
                        cells,
                    });
                }
            }
            let mut pending = rows.into_iter();
            while pending.len() != 0 {
                let columns = [
                    ("runId", ColumnKind::String),
                    ("Link #", ColumnKind::Number),
                ]
                .into_iter()
                .chain(fields.iter().map(|&name| (name, ColumnKind::String)));
                self.append_rows(name, columns, pending.by_ref().take(MAX_ROWS).collect());
            }
        }
        if self.sheets.len() > 16 {
            return Err(Error::Invalid(
                "Link Inspection exceeds the workbook limit. Use a separate Dataset.",
            ));
        }
        Ok(())
    }
}
