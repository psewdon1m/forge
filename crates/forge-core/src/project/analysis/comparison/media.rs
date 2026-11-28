use super::*;
use crate::data_links::{comparison_format, comparison_source};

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
    items: Vec<AssetRef>,
}

impl Project {
    pub fn comparison_media(&self, target: Uuid, link: Uuid) -> Result<ComparisonMediaCatalog> {
        let (space, _, _) = self.read_data_head()?;
        let collection = comparison_collection(self, &space, target, link)?;
        let items = collection
            .assets(&self.connection, 0..collection.len())?
            .into_iter()
            .filter(|item| comparison_format(item.format))
            .collect();
        Ok(ComparisonMediaCatalog {
            source_revision: collection.revision(),
            items,
        })
    }

    fn comparison_member(&self, selection: &ComparisonMediaSelection) -> Result<AssetRef> {
        let (space, _, _) = self.read_data_head()?;
        let collection =
            comparison_collection(self, &space, selection.target_id, selection.link_id)?;
        check_source_revision(&collection.revision(), Some(&selection.source_revision))?;
        collection
            .version(&self.connection, selection.version_id)?
            .filter(|asset| asset.format == selection.format && comparison_format(asset.format))
            .ok_or(Error::AssetUnavailable)
    }

    pub fn comparison_thumbnail(
        &self,
        selection: &ComparisonMediaSelection,
    ) -> Result<AssetPreview> {
        let asset = self.comparison_member(selection)?;
        if !is_image(asset.format) && !asset.format.is_vector() {
            return Err(Error::Invalid("Choose an image for Comparison"));
        }
        AssetStore::open(&self.root, &self.connection, false)?.visual_thumbnail(&asset, 384)
    }

    pub fn export_comparison_media(
        &self,
        selection: &ComparisonMediaSelection,
        destination: &Path,
    ) -> Result<()> {
        let asset = self.comparison_member(selection)?;
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        if asset.format.needs_display_image() {
            store.export_display_image(&asset, destination)
        } else {
            store.export(&asset, destination)
        }
    }
}

fn comparison_collection<'a>(
    project: &Project,
    space: &'a Space,
    target: Uuid,
    id: Uuid,
) -> Result<ManagedCollection<'a>> {
    AnalysisKind::Comparison.check_target(space, target)?;
    let (node, link) = linked_source(space, target, id)?;
    if link.target.port_id != "sources" || !comparison_source(&node.content, &link.source.port_id) {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "This link does not provide media for Comparison",
        ));
    }
    match &node.content {
        Content::Asset { asset } => Ok(ManagedCollection::File(Cow::Borrowed(asset))),
        Content::Portal { type_id, .. } if type_id == crate::editor::TYPE_ID => Ok(
            super::super::editor::output_asset(&project.connection, &project.root, space, node.id)?
                .map_or(ManagedCollection::Empty, |asset| {
                    ManagedCollection::File(Cow::Owned(asset))
                }),
        ),
        _ => ManagedCollection::all_gallery_media(node),
    }
}
