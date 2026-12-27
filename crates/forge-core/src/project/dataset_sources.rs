use super::privacy::public_report;
use super::*;
use crate::{checklist::Checklist, data_links::DataType};

pub(super) fn live_sources(space: &Space, target: Uuid) -> impl Iterator<Item = &DataLink> {
    space.links.iter().filter(move |link| {
        link.target.node_id == target
            && link.target.port_id == "data"
            && (matches!(
                link.data_type,
                DataType::ColorPalette
                    | DataType::ChecklistCompletionRecords
                    | DataType::CalendarRecords
                    | DataType::MetadataCollection
                    | DataType::TabularData
            ) || (matches!(link.data_type, DataType::TableSource | DataType::FileCollection) && space.nodes.iter().any(|node| node.id == link.source.node_id &&
                matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
                || crate::file_filter::Filter::from_content(&node.content).is_some())))
    })
}

impl Project {
    pub fn render_dataset_csv(&mut self, node_id: Uuid) -> Result<usize> {
        self.dataset_csv_outputs.remove(&node_id);
        let (space, revision, _) = self.read_data_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .ok_or(Error::Invalid("That Dataset is no longer in Space"))?;
        let (_, workbook) = self.dataset_output_at_depth(&space, node, 0, Some(revision))?;
        if workbook.sheets.is_empty() {
            return Err(Error::Invalid("Add a worksheet before exporting CSV files"));
        }
        let mut outputs = Vec::with_capacity(workbook.sheets.len());
        for (index, sheet) in workbook.sheets.iter().enumerate() {
            let mut bytes = Vec::new();
            workbook.write_sheet(index, dataset::Delimiter::Comma, &mut bytes)?;
            let name = sheet.name.replace(['<', '>', '"', '|'], "_");
            let title = name.trim_matches([' ', '.']);
            let title = if title.is_empty() { "Sheet" } else { title };
            let asset = AssetRef {
                asset_id: Uuid::new_v4(),
                version_id: Uuid::new_v4(),
                name: format!("{:02}-{title}.csv", index + 1),
                format: AssetFormat::Csv,
                bytes: bytes.len() as u64,
                sha256: digest(&bytes),
            };
            let mut file = metadata_cleaner::ephemeral()?;
            file.write_all(&bytes)?;
            outputs.push((asset, file));
        }
        let count = outputs.len();
        self.dataset_csv_outputs.insert(node_id, outputs);
        Ok(count)
    }

    pub(super) fn dataset_csv_assets(&self, node_id: Uuid) -> Vec<AssetRef> {
        self.dataset_csv_outputs
            .get(&node_id)
            .into_iter()
            .flatten()
            .map(|(asset, _)| asset.clone())
            .collect()
    }

    pub(super) fn open_dataset_csv_asset(&self, asset: &AssetRef) -> Result<Option<File>> {
        use std::io::Seek;

        let Some((_, file)) = self
            .dataset_csv_outputs
            .values()
            .flatten()
            .find(|(output, _)| output == asset)
        else {
            return Ok(None);
        };
        let mut file = file.try_clone()?;
        file.rewind()?;
        Ok(Some(file))
    }

    pub(super) fn dataset_output(
        &self,
        space: &Space,
        node: &Node,
    ) -> Result<(String, dataset::Workbook)> {
        self.dataset_output_at_depth(space, node, 0, None)
    }

    fn dataset_output_at_depth(
        &self,
        space: &Space,
        node: &Node,
        depth: usize,
        export_revision: Option<i64>,
    ) -> Result<(String, dataset::Workbook)> {
        if depth >= 32 {
            return Err(Error::Limit);
        }
        let mut workbook = dataset::Workbook::from_content(&node.content)?;
        let editable_count = workbook.sheets.len();
        for link in live_sources(space, node.id) {
            let (source, _) = linked_source(space, node.id, link.id)?;
            let pooled = matches!(&source.content, Content::Portal { type_id, .. } if type_id == data_links::POOL);
            let filtered = crate::file_filter::Filter::from_content(&source.content).is_some();
            let origins = if pooled || filtered {
                let collection = LinkedCollection::from_link(self, space, source, link)?;
                for mut file in collection.files(&self.connection, 0..collection.len())? {
                    let Some(format) = file.format().filter(|format| format.is_table()) else {
                        continue;
                    };
                    let table = match &file {
                        SourceFile::Managed(asset)
                            if self.open_generated_asset(asset)?.is_none() =>
                        {
                            let store = AssetStore::open(&self.root, &self.connection, false)?;
                            dataset::table_asset(&store, asset)?
                        }
                        _ => {
                            let mut bytes = Vec::new();
                            file.verify(
                                self,
                                &mut bytes,
                                crate::assets::MAX_FILE_BYTES,
                                || Ok(()),
                            )?;
                            let name = Path::new(file.name())
                                .file_stem()
                                .and_then(|name| name.to_str())
                                .unwrap_or(file.name());
                            dataset::table_file(bytes.as_slice(), format, name)?
                        }
                    };
                    workbook.append_pool_sheets(table)?;
                }
                if pooled {
                    sources::pool_sources(space, &space.links, source.id)?
                } else {
                    Vec::new()
                }
            } else {
                vec![(source, link)]
            };
            for (source, wire) in origins {
                match wire.data_type {
                    DataType::TabularData => {
                        let (_, upstream) = self.dataset_output_at_depth(
                            space,
                            source,
                            depth + 1,
                            export_revision,
                        )?;
                        workbook.append_pool_sheets(upstream)?;
                    }
                    DataType::TableSource if !pooled => {
                        if let Content::Asset { asset } = &source.content
                            && asset.format.is_table()
                        {
                            let store = AssetStore::open(&self.root, &self.connection, false)?;
                            workbook.append_pool_sheets(dataset::table_asset(&store, asset)?)?;
                        }
                    }
                    DataType::ColorPalette => {
                        let status = self.palette_status_at(space, source.id)?;
                        let colors = status
                            .latest
                            .as_ref()
                            .filter(|_| status.state == "current")
                            .map_or(&[][..], |summary| summary.aggregate.as_slice());
                        workbook.append_palette(&source.label, colors)?;
                    }
                    DataType::ChecklistCompletionRecords => {
                        workbook.append_checklist(
                            &source.label,
                            Checklist::from_content(&source.content)?,
                        );
                    }
                    DataType::CalendarRecords => {
                        let Content::Portal { payload, .. } = &source.content else {
                            unreachable!()
                        };
                        workbook.append_calendar(
                            &source.label,
                            crate::calendar::Calendar::entries_for_output(
                                space, source.id, payload,
                            )?,
                        );
                    }
                    DataType::MetadataCollection => {
                        let (name, rows, public) = match &source.content {
                            Content::Portal {
                                type_id, payload, ..
                            } if type_id == crate::web_sources::INSPECTION => {
                                // This report intentionally includes a validated host, unlike the
                                // anonymous file reports which suppress all domains and IPs.
                                let rows = crate::web_sources::Inspection::table(
                                    space, source.id, payload,
                                )?;
                                public_report::check_fields(
                                    rows.iter()
                                        .flat_map(|row| [&row[0], &row[2], &row[3], &row[4]])
                                        .map(String::as_str),
                                )?;
                                workbook.append_link_inspection(rows);
                                continue;
                            }
                            Content::Portal { type_id, .. }
                                if type_id == crate::workflow::METADATA_CLEANER =>
                            {
                                let config =
                                    crate::workflow::Document::from_content(&source.content)?;
                                let (rows, public) = self
                                    .cleaner_table(source.id, config.cleaner_mode()?.versioned());
                                (
                                    if public {
                                        "Sanitization results"
                                    } else {
                                        source.label.as_str()
                                    },
                                    rows,
                                    public,
                                )
                            }
                            Content::Portal { type_id, .. }
                                if type_id == crate::workflow::CONTENT_REDACTION =>
                            {
                                ("Mask verification", self.redaction_table(source.id), true)
                            }
                            Content::Portal { type_id, .. }
                                if type_id == crate::workflow::SEMANTIC_DEIDENTIFICATION =>
                            {
                                ("Disclosure review", self.semantic_table(source.id), true)
                            }
                            _ => {
                                let detailed =
                                    crate::data_links::metadata_details_enabled(&source.content);
                                if let Some(base_revision) = export_revision {
                                    self.prepare_metadata_table(space, source.id, base_revision)?;
                                }
                                let rows = self.metadata_table(space, source.id, detailed)?;
                                if export_revision.is_some() && rows.is_empty() {
                                    return Err(Error::Link(
                                        "SOURCE_CHANGED",
                                        "The Metadata Inspection input changed before CSV export",
                                    ));
                                }
                                (
                                    if detailed {
                                        "Inspection details"
                                    } else {
                                        "Inspection results"
                                    },
                                    rows,
                                    !detailed,
                                )
                            }
                        };
                        if public {
                            public_report::check_fields(
                                std::iter::once(name)
                                    .chain(rows.iter().flatten().map(String::as_str)),
                            )?;
                        }
                        workbook.append_metadata(name, rows, public);
                    }
                    _ => {}
                }
            }
        }
        let revision = if workbook.sheets.len() == editable_count {
            digest(Dataset::payload(&node.content)?.as_bytes())
        } else {
            digest(&encode(&workbook)?)
        };
        Ok((revision, workbook))
    }
}

pub(super) fn file_sheet_sources(
    db: &Connection,
    space: &Space,
    target: Option<Uuid>,
) -> Result<BTreeMap<Uuid, BTreeMap<usize, Uuid>>> {
    let mut sources = BTreeMap::<Uuid, Vec<Uuid>>::new();
    for link in space.links.iter().filter(|link| {
        link.data_type == DataType::TableSource
            && link.target.port_id == "data"
            && target.is_none_or(|id| link.target.node_id == id)
    }) {
        let source = space
            .nodes
            .iter()
            .find(|node| node.id == link.source.node_id);
        if matches!(source.map(|node| &node.content), Some(Content::Asset { asset }) if asset.format.is_table())
        {
            sources
                .entry(link.target.node_id)
                .or_default()
                .push(link.id);
        }
    }
    let mut result = BTreeMap::new();
    for (node_id, links) in sources {
        let Some(node) = space.nodes.iter().find(|node| node.id == node_id) else {
            continue;
        };
        if Dataset::payload(&node.content).is_err() {
            continue;
        }
        let workbook = dataset::Workbook::from_content(&node.content)?;
        let mut sheet_links = BTreeMap::new();
        for link in links {
            let indices: Vec<_> = workbook.file_sheet_indices(link).collect();
            if indices.is_empty() {
                for index in legacy_file_sheets(db, space.project_id, node_id, link, &workbook)? {
                    sheet_links.entry(index).or_insert(link);
                }
            } else {
                sheet_links.extend(indices.into_iter().map(|index| (index, link)));
            }
        }
        if !sheet_links.is_empty() {
            result.insert(node_id, sheet_links);
        }
    }
    Ok(result)
}

fn legacy_file_sheets(
    db: &Connection,
    project: Uuid,
    node: Uuid,
    link: Uuid,
    workbook: &dataset::Workbook,
) -> Result<Vec<usize>> {
    // Before worksheets stored their link ID, a file connection copied sheets in the same revision.
    let created: Option<i64> = db
        .query_row(
            "SELECT revision FROM revisions WHERE reason = 'connect'
         AND instr(CAST(snapshot AS TEXT), ?1) > 0 ORDER BY revision LIMIT 1",
            [format!(r#""id":"{link}""#)],
            |row| row.get(0),
        )
        .optional()?;
    let Some(created) = created.filter(|revision| *revision > 0) else {
        return Ok(Vec::new());
    };
    let after = read_snapshot(db, project, created)?;
    if !after
        .links
        .iter()
        .any(|candidate| candidate.id == link && candidate.target.node_id == node)
    {
        return Ok(Vec::new());
    }
    let before = read_snapshot(db, project, created - 1)?;
    if before.links.iter().any(|candidate| candidate.id == link) {
        return Ok(Vec::new());
    }
    let (Some(before), Some(after)) = (
        before.nodes.iter().find(|candidate| candidate.id == node),
        after.nodes.iter().find(|candidate| candidate.id == node),
    ) else {
        return Ok(Vec::new());
    };
    let before = dataset::Workbook::from_content(&before.content)?;
    let after = dataset::Workbook::from_content(&after.content)?;
    Ok(workbook.legacy_file_sheet_indices(&before, &after))
}
