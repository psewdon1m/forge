use super::protected::{self, Protection};
use super::public_projection::public_format;
use super::reports::ReportRows;
use super::*;
use serde_json::Value;

const DETAIL_ROWS: usize = 100_000;
const DETAIL_BYTES: usize = 32 * 1024 * 1024;
const CELL_BYTES: usize = 8_192;

#[derive(Default)]
pub(super) struct DetailRows {
    rows: Vec<[String; 5]>,
    bytes: usize,
}

impl DetailRows {
    fn add(
        &mut self,
        number: &str,
        group: &str,
        key: &str,
        value: &str,
        origin: &str,
    ) -> Result<()> {
        let mut remaining = value;
        let mut part = 1;
        loop {
            let (piece, rest) = remaining.split_at(remaining.floor_char_boundary(CELL_BYTES));
            let field = if part > 1 || !rest.is_empty() {
                format!("{key} [part {part}]")
            } else {
                key.to_owned()
            };
            let row = [
                number.into(),
                group.into(),
                field,
                piece.into(),
                origin.into(),
            ];
            // Allow for JSON quoting and the row identifiers added by Dataset.
            self.bytes += serde_json::to_string(&row)?.len() + 64;
            if self.rows.len() >= DETAIL_ROWS || self.bytes > DETAIL_BYTES {
                return Err(Error::Link(
                    "METADATA_DETAIL_LIMIT",
                    "The full inspection exceeds 100,000 rows or 32 MiB of table data. Inspect a smaller set of files to retain every result.",
                ));
            }
            self.rows.push(row);
            if rest.is_empty() {
                return Ok(());
            }
            remaining = rest;
            part += 1;
        }
    }

    pub(super) fn report(&mut self, number: &str, group: &str, report: &Value) -> Result<()> {
        self.value(number, group, "", report, 4)
    }

    fn value(
        &mut self,
        number: &str,
        group: &str,
        key: &str,
        value: &Value,
        depth: u8,
    ) -> Result<()> {
        match value {
            Value::Object(fields) if !fields.is_empty() && depth > 0 => {
                for (field, value) in fields {
                    let field = if key.is_empty() {
                        field.clone()
                    } else {
                        format!("{key}.{field}")
                    };
                    self.value(number, group, &field, value, depth - 1)?;
                }
            }
            Value::Array(items) if !items.is_empty() && depth > 0 => {
                for (index, item) in items.iter().enumerate() {
                    self.value(
                        number,
                        group,
                        &format!("{key}[{}]", index + 1),
                        item,
                        depth - 1,
                    )?;
                }
            }
            Value::String(text)
                if !text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) =>
            {
                self.add(number, group, key, text, "Recorded")?;
            }
            _ => self.add(
                number,
                group,
                key,
                &serde_json::to_string(value)?,
                "Recorded",
            )?,
        }
        Ok(())
    }

    fn file(&mut self, number: &str, file: &MetadataFile) -> Result<()> {
        let asset = &file.asset;
        self.add(number, "General", "Name", asset.name(), "Filesystem")?;
        self.add(
            number,
            "General",
            "Size (bytes)",
            &asset.bytes().to_string(),
            "Filesystem",
        )?;
        self.add(
            number,
            "General",
            "Version ID",
            &asset.version_id().to_string(),
            "Derived",
        )?;
        if let SourceFile::Managed(asset) = asset {
            self.add(number, "General", "File SHA-256", &asset.sha256, "Derived")?;
        }
        if let Some(format) = asset.format() {
            self.add(
                number,
                "General",
                "Extension",
                format.suffix(),
                "Filesystem",
            )?;
        }
        if let Some(issue) = &file.issue {
            self.add(number, "Coverage", "Inspection issue", issue, "Derived")?;
        }
        if let Some(image) = &file.image {
            self.report(number, "Image", &serde_json::to_value(image)?)?;
        }
        if let Some(inspection) = &file.inspection {
            let mut summary = serde_json::to_value(inspection)?;
            if let Some(fields) = summary.as_object_mut() {
                fields.remove("fields");
            }
            self.report(number, "Inspection", &summary)?;
            for field in &inspection.fields {
                let origin = match field.origin {
                    Origin::Filesystem => "Filesystem",
                    Origin::Derived => "Derived",
                    Origin::Embedded => "Embedded",
                };
                self.add(number, &field.group, &field.label, &field.value, origin)?;
                if let Some(tag) = &field.source_tag {
                    self.add(
                        number,
                        &field.group,
                        &format!("{} (source tag)", field.label),
                        tag,
                        origin,
                    )?;
                }
            }
        }
        Ok(())
    }
}

impl Project {
    pub(in crate::project) fn prepare_metadata_table(
        &self,
        space: &Space,
        target: Uuid,
        base_revision: i64,
    ) -> Result<()> {
        let status = self.metadata_status_at(space, target)?;
        if status.state != "current" {
            self.run_metadata(
                &MetadataRequest {
                    operation_id: Uuid::new_v4(),
                    base_revision,
                    target_id: target,
                },
                |_| Ok(()),
            )?;
        }
        Ok(())
    }

    pub(in crate::project) fn metadata_table(
        &self,
        space: &Space,
        target: Uuid,
        detailed: bool,
    ) -> Result<Vec<[String; 5]>> {
        let status = self.metadata_status_at(space, target)?;
        let Some(summary) = status.latest.filter(|_| status.state == "current") else {
            return Ok(Vec::new());
        };
        let records = AnalysisRecords::new(&self.connection, AnalysisKind::Metadata, target);
        let files: Vec<MetadataFile> = records.result(summary.provenance.id)?;
        let profiles = Self::metadata_reader_profiles();
        let mut rows = Vec::new();
        let mut details = detailed.then(DetailRows::default);
        for (index, mut file) in files.into_iter().enumerate() {
            let number = (index + 1).to_string();
            if let Some(details) = &mut details {
                redact_file_paths(&mut file);
                details.file(&number, &file)?;
            } else {
                rows.push([
                    number.clone(),
                    "General".into(),
                    "Source".into(),
                    format!("Source {number}"),
                    "Derived".into(),
                ]);
                append_file(&file, |group, field, value, origin| {
                    rows.push([
                        number.clone(),
                        group.into(),
                        field.into(),
                        value,
                        origin.into(),
                    ]);
                });
            }
            self.append_metadata_reports(
                target,
                summary.provenance.id,
                &file.asset,
                &number,
                &profiles,
                match &mut details {
                    Some(details) => ReportRows::Detailed(details),
                    None => ReportRows::Public(&mut rows),
                },
            )?;
        }

        let mut add = |group: &str, field: &str, value: String| {
            rows.push([
                String::new(),
                group.into(),
                field.into(),
                value,
                "Derived".into(),
            ]);
        };
        add("Summary", "Files inspected", summary.item_count.to_string());
        add(
            "Summary",
            "Unavailable files",
            summary.unavailable_count.to_string(),
        );
        if let Some(collection) = summary.collection {
            collection.table_fields(&mut add);
            if let Some(details) = &mut details {
                details.report("", "Collection", &serde_json::to_value(collection)?)?;
            }
        }
        if let Some(mut details) = details {
            rows.append(&mut details.rows);
        }
        Ok(rows)
    }
}

fn append_file(file: &MetadataFile, mut add: impl FnMut(&str, &str, String, &'static str)) {
    let MetadataFile {
        asset,
        image,
        inspection,
        issue,
    } = file;
    let format = inspection
        .as_ref()
        .and_then(|item| public_format(&item.format))
        .or_else(|| {
            asset
                .format()
                .and_then(|format| public_format(format.suffix()))
        })
        .unwrap_or("Unknown");
    add("General", "Format", format.into(), "Derived");
    add(
        "General",
        "Size (bytes)",
        asset.bytes().to_string(),
        "Derived",
    );
    if let Some(image) = image {
        let state = match image.exif {
            ExifStatus::Absent => "None found",
            ExifStatus::Available => "Available",
            ExifStatus::Unreadable => "Unreadable",
        };
        add("General", "EXIF", state.into(), "Embedded");
    }
    if inspection.as_ref().is_some_and(|data| data.location)
        || image.as_ref().is_some_and(|image| image.location_available)
    {
        add("General", "Location metadata", "Present".into(), "Embedded");
    }
    if issue.is_some() {
        add("General", "Inspection issue", "Present".into(), "Derived");
    }
    let dimensions = inspection
        .as_ref()
        .and_then(|item| item.dimensions)
        .or_else(|| image.as_ref().map(|image| [image.width, image.height]));
    if let Some([width, height]) = dimensions {
        add(
            "General",
            "Dimensions",
            format!("{width} × {height} px"),
            "Derived",
        );
    }
    if let Some(inspection) = inspection {
        if let Some(coverage) = &inspection.coverage.source_bytes {
            add(
                "Coverage",
                "Source byte verification",
                coverage.status.label().into(),
                "Derived",
            );
            add(
                "Coverage",
                "Source bytes examined",
                coverage.visited.to_string(),
                "Derived",
            );
            add(
                "Coverage",
                "Source bytes verified",
                coverage.verified.to_string(),
                "Derived",
            );
        }
        for (group, label) in [
            ("Document", "Page count"),
            ("Archive", "Archive entries"),
            ("Video", "Video streams"),
            ("Audio", "Audio streams"),
        ] {
            let value = inspection
                .fields
                .iter()
                .find(|field| {
                    field.origin != Origin::Filesystem
                        && field.group == group
                        && field.label == label
                })
                .and_then(|field| field.value.parse::<u64>().ok());
            if let Some(count) = value {
                add(group, label, count.to_string(), "Derived");
            }
        }
        if inspection.fields.iter().any(|field| {
            field.origin == Origin::Embedded
                && (field.protection == Some(Protection::SourceEmbeddedPath)
                    || protected::is_path(&field.value))
        }) {
            add("General", "Embedded path", "Present".into(), "Embedded");
        }
    }
}
