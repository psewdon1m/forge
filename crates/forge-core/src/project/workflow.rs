use super::*;

pub fn workflow_zip(
    paths: &[(String, PathBuf)],
    destination: &Path,
    level: u8,
    mut progress: impl FnMut(u64, u64) -> Result<()>,
) -> Result<()> {
    use std::io::{Read, Write};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    if paths.is_empty() || paths.len() > 5000 || !matches!(level, 1 | 6 | 9) {
        return Err(Error::Invalid("Invalid ZIP compression job"));
    }
    // DOCX parts are small. Some Word-compatible readers reject ZIP64 headers for them.
    let large_members = destination
        .extension()
        .is_none_or(|extension| extension != "docx");
    let (sizes, total) = work_sizes(paths.iter().map(|(_, source)| source.as_path()))?;
    crate::assets::publish_export(destination, |file| {
        let zip_error = |_| Error::Invalid("Could not create ZIP archive");
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(i64::from(level)))
            .large_file(large_members);
        let mut completed = 0;
        let mut buffer = [0; 64 * 1024];
        progress(0, total)?;
        for ((name, source), size) in paths.iter().zip(sizes) {
            if name.ends_with('/') && source.is_dir() {
                zip.add_directory(name, options).map_err(zip_error)?;
                completed += size;
                progress(completed, total)?;
                continue;
            }
            zip.start_file(name, options).map_err(zip_error)?;
            let mut input = File::open(source)?;
            let mut written = 0;
            loop {
                let count = input.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                zip.write_all(&buffer[..count])?;
                written += count as u64;
                progress(completed + written.min(size), total)?;
            }
            completed += size;
        }
        zip.finish().map_err(zip_error)?;
        Ok(())
    })
}

fn work_sizes<'a>(paths: impl Iterator<Item = &'a Path>) -> Result<(Vec<u64>, u64)> {
    let sizes = paths
        .map(|path| Ok(path.metadata()?.len().max(1)))
        .collect::<Result<Vec<_>>>()?;
    let total = sizes
        .iter()
        .try_fold(0u64, |total, size| total.checked_add(*size))
        .ok_or(Error::Invalid("The workflow exceeds the supported size"))?;
    Ok((sizes, total))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentaryPage {
    #[serde(flatten)]
    files: AssetPage,
    archive_name: Option<String>,
    saved_at: Option<String>,
}

impl Project {
    pub fn converter_input_formats(&self, target_id: Uuid) -> Result<Vec<String>> {
        let (space, _, _) = self.read_data_head()?;
        if !space.nodes.iter().any(|node| {
            node.id == target_id
                && matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. }
                    if type_id == crate::workflow::CONVERTER)
        }) {
            return Err(Error::Invalid("Choose a Converter object"));
        }
        let mut formats = std::collections::BTreeSet::new();
        for input in space.links.iter().filter(|link| {
            link.target.node_id == target_id
                && link.target.port_id == "files"
                && matches!(
                    link.data_type,
                    DataType::FileCollection | DataType::ImageCollection
                )
        }) {
            let (source, link) = linked_source(&space, target_id, input.id)?;
            let collection = LinkedCollection::from_link(self, &space, source, link)?;
            for file in collection.files(&self.connection, 0..collection.len())? {
                if file.format().is_some()
                    && let Some(extension) = Path::new(file.name())
                        .extension()
                        .and_then(|name| name.to_str())
                {
                    formats.insert(extension.to_ascii_lowercase());
                }
            }
        }
        Ok(formats.into_iter().collect())
    }

    pub fn documentary_files(
        &self,
        target_id: Uuid,
        revision: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<DocumentaryPage> {
        let document = self.documentary_document(target_id)?;
        // Earlier revisions only stored the published files. Their first output
        // version identifies the workflow run that published the collection.
        let saved_at = match (document.archive_name.as_ref(), document.output.first()) {
            (None, Some(item)) => self
                .connection
                .query_row(
                    "SELECT occurred_at FROM revisions
                     WHERE reason='runWorkflow' AND instr(snapshot, CAST(?1 AS BLOB)) > 0
                     ORDER BY revision LIMIT 1",
                    [item.version_id.to_string()],
                    |row| row.get(0),
                )
                .optional()?,
            _ => None,
        };
        let collection = ManagedCollection::from_items(document.output);
        let source_revision = collection.revision();
        check_source_revision(&source_revision, revision)?;
        let total = collection.len();
        let end = page_bounds(offset, limit, total)?;
        Ok(DocumentaryPage {
            files: AssetPage {
                source_revision,
                total,
                next_offset: (end < total).then_some(end),
                items: collection.assets(&self.connection, offset..end)?,
                image_dimensions: None,
            },
            archive_name: document.archive_name,
            saved_at,
        })
    }

    pub(super) fn documentary_document(
        &self,
        target_id: Uuid,
    ) -> Result<crate::workflow::Document> {
        let (space, _, _) = self.read_data_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| {
                node.id == target_id
                    && matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::workflow::DOCUMENTS)
            })
            .ok_or(Error::Invalid("Choose a Documentary object"))?;
        crate::workflow::Document::from_content(&node.content)
    }

    pub fn export_linked_workflow_file(
        &self,
        target_id: Uuid,
        link_id: Uuid,
        source_revision: &str,
        version_id: Uuid,
        destination: &Path,
        display_image: bool,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        let (source, link) = linked_source(&space, target_id, link_id)?;
        let collection = LinkedCollection::from_link(self, &space, source, link)?;
        check_source_revision(&collection.revision(), Some(source_revision))?;
        let file = collection
            .version(&self.connection, version_id)?
            .ok_or(Error::AssetUnavailable)?;
        if self.is_verified_privacy_version(version_id) {
            return Err(crate::project::privacy::receipts::rejected(
                "Privacy outputs require Verified Export",
            ));
        }
        if display_image {
            if !file.format().is_some_and(AssetFormat::needs_display_image)
                || AssetFormat::from_path(destination)? != AssetFormat::Png
            {
                return Err(Error::Invalid("Choose a display image in PNG format"));
            }
            return self.export_source_for_viewing(file, destination);
        }
        let mut file = file;
        crate::assets::publish_export(destination, |output| {
            file.verify(self, output, MAX_SPACE_IMPORT_BYTES, || Ok(()))
        })
    }

    pub fn publish_workflow(
        &mut self,
        id: Uuid,
        operation_id: Uuid,
        base_revision: i64,
        paths: Vec<PathBuf>,
        archive_path: Option<PathBuf>,
        mut progress: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<i64> {
        let (space, head, _) = self.read_data_head()?;
        if head != base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == id)
            .ok_or(Error::Invalid("The workflow object was removed"))?;
        let Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } = &node.content
        else {
            return Err(Error::Invalid("Choose a workflow that produces files"));
        };
        if !crate::workflow::produces_files(type_id)
            || crate::workflow::privacy_producer(type_id)
            || (paths.is_empty() && type_id != crate::workflow::DOCUMENTS)
            || paths.len() > 5000
        {
            return Err(Error::Invalid("Invalid workflow output"));
        }

        if archive_path.is_some() != (type_id == crate::workflow::DOCUMENTS) {
            return Err(Error::Invalid(
                "A Documentary revision requires one ZIP archive",
            ));
        }

        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let result = (|| {
            let all_paths = paths.iter().chain(archive_path.iter());
            let count = paths.len() + usize::from(archive_path.is_some());
            let mut remaining = count as u64 * MAX_SPACE_IMPORT_BYTES;
            let mut assets = Vec::with_capacity(count);
            let (sizes, total) = work_sizes(all_paths.clone().map(PathBuf::as_path))?;
            let mut completed = 0;
            for (path, size) in all_paths.zip(sizes) {
                assets.push(store.prepare_with_progress(
                    &self.connection,
                    path,
                    &mut remaining,
                    None,
                    matches!(
                        type_id.as_str(),
                        crate::workflow::COMPRESSOR | crate::workflow::DOCUMENTS
                    ),
                    |bytes, _| progress(completed + bytes.min(size), total),
                )?);
                completed += size;
            }
            let item = |asset: &AssetRef| GalleryItem {
                asset_id: asset.asset_id,
                version_id: asset.version_id,
            };
            let (archive, archive_name) = if archive_path.is_some() {
                let archive = &assets[paths.len()];
                if archive.format != AssetFormat::Zip {
                    return Err(Error::Invalid("The revision archive must be a ZIP"));
                }
                (Some(item(archive)), Some(archive.name.clone()))
            } else {
                (None, None)
            };
            let output = assets[..paths.len()].iter().map(item).collect();
            self.apply_edit(
                EditRequest {
                    operation_id,
                    base_revision,
                    change: Change::PublishWorkflow {
                        id,
                        output,
                        archive,
                        archive_name,
                    },
                },
                |_| {
                    Err(Error::Invalid(
                        "PDF extraction is unavailable for this operation",
                    ))
                },
                &assets,
                &[],
            )
        })();
        if result.is_err() {
            store.recover(&self.connection)?;
        }
        result
    }
}
