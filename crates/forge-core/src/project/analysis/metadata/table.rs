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
        let mut rows = Vec::new();
        for (index, file) in files.into_iter().enumerate() {
            let number = (index + 1).to_string();
            let version = file.asset.version_id();
            append_file(file, |group, field, value, origin| {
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
                version,
                &number,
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
        let provenance = summary.provenance;
        for (field, value) in [
            ("Calculated at (UTC)", provenance.calculated_at),
            ("Algorithm", provenance.algorithm),
            ("Result SHA-256", provenance.result_digest),
            ("Result ID", provenance.id.to_string()),
            ("Project revision", provenance.project_revision.to_string()),
            ("Source revision", provenance.source.revision),
            ("Source link ID", provenance.source.link_id.to_string()),
            ("Source node ID", provenance.source.node_id.to_string()),
            ("Source port", provenance.source.port_id),
            (
                "Contract version",
                provenance.source.contract_version.to_string(),
            ),
        ] {
            add("Provenance", field, value);
        }
        Ok(rows)
    }
}

fn append_file(file: MetadataFile, mut add: impl FnMut(&str, &str, String, &'static str)) {
    let MetadataFile {
        asset,
        image,
        inspection,
        issue,
    } = file;
    let format = inspection
        .as_ref()
        .map(|item| item.format.clone())
        .or_else(|| {
            asset
                .format()
                .map(|format| format.suffix().to_ascii_uppercase())
        })
        .unwrap_or_else(|| "Unknown".into());
    add("General", "Name", asset.name().into(), "Filesystem");
    add("General", "Format", format, "Derived");
    add(
        "General",
        "Size (bytes)",
        asset.bytes().to_string(),
        "Filesystem",
    );
    let sha = match &asset {
        SourceFile::Managed(file) => Some(&file.sha256),
        SourceFile::Directory(file) => file.sha256.as_ref(),
    };
    if let Some(sha) = sha {
        add("General", "File SHA-256", sha.clone(), "Derived");
    }
    if let Some(image) = &image {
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
        add(
            "General",
            "GPS location available",
            "Yes".into(),
            "Embedded",
        );
    }
    if let Some(issue) = issue {
        add("General", "Inspection issue", issue, "Derived");
    }
    if let Some(mut inspection) = inspection {
        add("General", "MIME type", inspection.mime, "Derived");
        if let Some(coverage) = inspection.coverage.source_bytes {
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
        inspection.fields.sort_by(|a, b| {
            let group = |field: &details::Field| field.group != "General";
            group(a).cmp(&group(b)).then_with(|| a.group.cmp(&b.group))
        });
        for field in inspection.fields {
            let origin = match field.origin {
                Origin::Filesystem => "Filesystem",
                Origin::Embedded => "Embedded",
                Origin::Derived => "Derived",
            };
            let label = match field.label.as_str() {
                "Filesystem created" => "Filesystem created (Unix ms)",
                "Filesystem modified" => "Filesystem modified (Unix ms)",
                label => label,
            };
            add(&field.group, label, field.value, origin);
        }
    } else if let Some(image) = image {
        add(
            "General",
            "Dimensions",
            format!("{} × {} px", image.width, image.height),
            "Embedded",
        );
        for field in image.fields {
            add("Camera", &field.label, field.value, "Embedded");
        }
    }
}
