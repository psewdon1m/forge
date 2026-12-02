use super::*;
use crate::data_links::{POOL, comparison_format, comparison_source};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComparisonMediaSelection {
    target_id: Uuid,
    link_id: Uuid,
    source_revision: String,
    version_id: Uuid,
    format: AssetFormat,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComparisonMediaCatalog {
    source_revision: String,
    items: Vec<SourceFile>,
}

impl Project {
    pub fn comparison_media(&self, target: Uuid, link: Uuid) -> Result<ComparisonMediaCatalog> {
        let (space, _, _) = self.read_data_head()?;
        let (collection, pooled) = comparison_collection(self, &space, target, link)?;
        let items = collection
            .files(&self.connection, 0..collection.len())?
            .into_iter()
            .filter(|item| {
                item.format()
                    .is_some_and(|format| comparable(format, pooled))
            })
            .collect();
        Ok(ComparisonMediaCatalog {
            source_revision: collection.revision(),
            items,
        })
    }

    fn comparison_member(&self, selection: &ComparisonMediaSelection) -> Result<SourceFile> {
        let (space, _, _) = self.read_data_head()?;
        let (collection, pooled) =
            comparison_collection(self, &space, selection.target_id, selection.link_id)?;
        check_source_revision(&collection.revision(), Some(&selection.source_revision))?;
        collection
            .version(&self.connection, selection.version_id)?
            .filter(|file| {
                file.format() == Some(selection.format) && comparable(selection.format, pooled)
            })
            .ok_or(Error::AssetUnavailable)
    }

    pub fn comparison_thumbnail(
        &self,
        selection: &ComparisonMediaSelection,
    ) -> Result<AssetPreview> {
        let mut file = self.comparison_member(selection)?;
        let format = selection.format;
        if !is_image(format) && !format.is_vector() {
            return Err(Error::Invalid("Choose an image for Comparison"));
        }
        let mut bytes = Vec::new();
        if let SourceFile::Managed(asset) = &file {
            if self.verify_generated_asset(asset, &mut bytes, MAX_FILE_BYTES, || Ok(()))? {
                return crate::assets::visual_thumbnail_bytes(bytes, format, 384);
            }
            return AssetStore::open(&self.root, &self.connection, false)?
                .visual_thumbnail(asset, 384);
        }
        file.verify(self, &mut bytes, MAX_FILE_BYTES, || Ok(()))?;
        crate::assets::visual_thumbnail_bytes(bytes, format, 384)
    }

    pub fn export_comparison_media(
        &self,
        selection: &ComparisonMediaSelection,
        destination: &Path,
    ) -> Result<()> {
        let file = self.comparison_member(selection)?;
        self.export_source_for_viewing(file, destination)
    }
}

fn comparison_collection<'a>(
    project: &Project,
    space: &'a Space,
    target: Uuid,
    id: Uuid,
) -> Result<(LinkedCollection<'a>, bool)> {
    AnalysisKind::Comparison.check_target(space, target)?;
    let (node, link) = linked_source(space, target, id)?;
    if link.target.port_id != "sources" || !comparison_source(&node.content, &link.source.port_id) {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "This link does not provide media for Comparison",
        ));
    }
    if matches!(&node.content, Content::Portal { type_id, .. } if type_id == POOL) {
        return Ok((LinkedCollection::pool(project, space, node.id)?, true));
    }
    let collection = match &node.content {
        Content::Asset { asset } => Ok(LinkedCollection::Managed(ManagedCollection::File(
            Cow::Borrowed(asset),
        ))),
        Content::Portal { type_id, .. } if type_id == crate::workflow::EDITOR => {
            LinkedCollection::from_link(project, space, node, link)
        }
        Content::Portal { type_id, .. } if type_id == crate::editor::TYPE_ID => {
            Ok(LinkedCollection::Managed(
                super::super::editor::output_asset(
                    &project.connection,
                    &project.root,
                    space,
                    node.id,
                )?
                .map_or(ManagedCollection::Empty, |asset| {
                    ManagedCollection::File(Cow::Owned(asset))
                }),
            ))
        }
        _ => ManagedCollection::all_gallery_media(node).map(LinkedCollection::Managed),
    }?;
    Ok((collection, false))
}

fn comparable(format: AssetFormat, pooled: bool) -> bool {
    comparison_format(format) && !(pooled && format == AssetFormat::Pdf)
}
