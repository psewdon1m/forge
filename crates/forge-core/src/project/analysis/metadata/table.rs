use super::protected::{self, Protection};
use super::public_projection::public_format;
use super::*;

impl Project {
    pub(in crate::project) fn metadata_table(
        &self,
        space: &Space,
        target: Uuid,
    ) -> Result<Vec<[String; 5]>> {
        let status = self.metadata_status_at(space, target)?;
        let Some(summary) = status.latest.filter(|_| status.state == "current") else {
            return Ok(Vec::new());
        };
        let records = AnalysisRecords::new(&self.connection, AnalysisKind::Metadata, target);
        let files: Vec<MetadataFile> = records.result(summary.provenance.id)?;
        let profiles = Self::metadata_reader_profiles();
        let mut rows = Vec::new();
        for (index, file) in files.into_iter().enumerate() {
            let number = (index + 1).to_string();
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
            self.append_metadata_reports(
                target,
                summary.provenance.id,
                &file.asset,
                &number,
                &profiles,
                &mut rows,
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
