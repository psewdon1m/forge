use std::collections::HashSet;

use super::*;
use crate::assets::MAX_FILE_BYTES;

impl Project {
    pub(super) fn connect_directory_to_gallery(
        &mut self,
        request: &EditRequest,
        extract_pdf: crate::research::PdfExtractor,
    ) -> Result<Option<i64>> {
        if !matches!(
            request.change,
            Change::Connect { .. } | Change::AddConnected { .. }
        ) {
            return Ok(None);
        }
        let (mut space, revision, _) = self.read_head()?;
        if revision != request.base_revision
            || request.operation_id.is_nil()
            || !space
                .nodes
                .iter()
                .any(|node| directory::Directory::from_content(&node.content).is_ok())
        {
            return Ok(None);
        }
        let before = data_links::resolved_links(&space.nodes, &space.links).into_owned();
        apply_connection(&mut space, request.change.clone())?;
        let after = data_links::resolved_links(&space.nodes, &space.links);
        let mut files = Vec::new();
        let mut seen = HashSet::new();
        for link in new_connections(&before, &after) {
            let Some(target) = space.nodes.iter().find(|node| {
                node.id == link.target.node_id
                    && data_links::is_gallery_input(&node.content, &link.target.port_id)
            }) else {
                continue;
            };
            let Some(source) = space
                .nodes
                .iter()
                .find(|node| node.id == link.source.node_id)
            else {
                continue;
            };
            let candidates = if let Ok(directory) =
                directory::Directory::from_content(&source.content)
            {
                directory::file_collection(&self.root, &directory)?.files
            } else if matches!(&source.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
            {
                let mut resolved = space.clone();
                resolved.links = after.to_vec();
                let collection = LinkedCollection::pool(self, &resolved, source.id)?;
                collection
                    .files(&self.connection, 0..collection.len())?
                    .into_iter()
                    .filter_map(|file| {
                        if let SourceFile::Directory(file) = file {
                            Some(file)
                        } else {
                            None
                        }
                    })
                    .collect()
            } else {
                continue;
            };
            let existing: HashSet<_> = gallery(target)?
                .items
                .into_iter()
                .map(|item| item.asset_id)
                .collect();
            for file in candidates {
                if file.format.is_some_and(data_links::is_gallery_media)
                    && !existing.contains(&file.asset_id)
                    && seen.insert(file.asset_id)
                {
                    files.push(file);
                }
            }
        }
        if files.is_empty() {
            return Ok(None);
        }
        if files.len() > MAX_FILES
            || files.iter().any(|file| file.bytes > MAX_FILE_BYTES)
            || files.iter().map(|file| file.bytes).sum::<u64>() > MAX_BATCH_BYTES
        {
            return Err(Error::Invalid(
                "Choose a folder with up to 50 media files and 512 MiB of media",
            ));
        }

        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let result = (|| {
            let mut batch = Vec::with_capacity(files.len());
            for file in files {
                let asset =
                    store.prepare_directory_media(&self.connection, &self.root, &file, &batch)?;
                batch.push(crate::assets::ImportItem {
                    name: file.name,
                    asset: Some(asset),
                    node_id: None,
                    error_code: None,
                    message: None,
                });
            }
            let staged: Vec<_> = batch.into_iter().filter_map(|item| item.asset).collect();
            self.apply_edit(request.clone(), extract_pdf, &staged, &[])
                .map(Some)
        })();
        if result.is_err() {
            store.recover(&self.connection)?;
        }
        result
    }
}

pub(super) fn append_media(
    db: &Connection,
    root: &Dir,
    space: &mut Space,
    link: &DataLink,
    staged: &[AssetRef],
) -> Result<()> {
    let target_id = link.target.node_id;
    let source = space
        .nodes
        .iter()
        .find(|node| node.id == link.source.node_id)
        .ok_or(Error::Invalid("Gallery source is unavailable"))?;
    let from_directory =
        matches!(&source.content, Content::Portal { type_id, .. } if type_id == DIRECTORY_TYPE);
    let accepts_staged = from_directory
        || matches!(&source.content, Content::Portal { type_id, .. } if type_id == data_links::POOL);
    let managed = if from_directory {
        Vec::new()
    } else {
        let collection = ManagedCollection::from_link(db, root, space, source, link)?;
        collection.assets(db, 0..collection.len())?
    };
    let target = space.node_mut(target_id)?;
    let mut collection = gallery(target)?;
    let mut ids: HashSet<_> = collection.items.iter().map(|item| item.asset_id).collect();
    collection.items.extend(
        managed
            .iter()
            .chain(if accepts_staged { staged } else { &[] })
            .filter(|asset| data_links::is_gallery_media(asset.format))
            .filter(|asset| ids.insert(asset.asset_id))
            .map(|asset| GalleryItem {
                asset_id: asset.asset_id,
                version_id: asset.version_id,
            }),
    );
    set_gallery(target, &collection)?;
    space.validate()
}
