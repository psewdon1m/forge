use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

use rusqlite::OptionalExtension;
use serde::Deserialize;
use uuid::Uuid;

use super::{ASSET_METADATA_QUERY, EditRequest, Project};
use crate::{
    AssetRef, Change, Content, Error, Node, Result, assets::AssetStore, data_links::GALLERY,
};

const MAX_CLIPBOARD_FILES: usize = 50;
const MAX_CLIPBOARD_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClipboardAttachment {
    pub asset: AssetRef,
    pub source: PathBuf,
}

impl Project {
    pub fn clipboard_assets(&self, ids: &[Uuid]) -> Result<Vec<AssetRef>> {
        let (space, _, _) = self.read_head()?;
        let ids: BTreeSet<_> = ids.iter().copied().collect();
        self.selection_assets(
            space.nodes.iter().filter(|node| ids.contains(&node.id)),
            false,
        )
    }

    pub fn template_assets(&self, nodes: &[Node]) -> Result<Vec<AssetRef>> {
        self.selection_assets(nodes.iter(), true)
    }

    fn selection_assets<'a>(
        &self,
        nodes: impl Iterator<Item = &'a Node>,
        template: bool,
    ) -> Result<Vec<AssetRef>> {
        let mut references = BTreeSet::new();
        for node in nodes {
            references.extend(clipboard_references(node)?);
        }
        let mut lookup = self.connection.prepare(ASSET_METADATA_QUERY)?;
        let mut assets = Vec::new();
        let mut remaining = MAX_CLIPBOARD_BYTES;
        for id in references {
            let stored: String = lookup.query_row([id.to_string()], |row| row.get(0))?;
            let asset: AssetRef = serde_json::from_str(&stored)?;
            if template || (asset.bytes <= remaining && assets.len() < MAX_CLIPBOARD_FILES) {
                remaining = remaining.saturating_sub(asset.bytes);
                assets.push(asset);
            }
        }
        Ok(assets)
    }

    pub fn export_clipboard_asset(
        &self,
        id: Uuid,
        destination: &Path,
        template: bool,
    ) -> Result<()> {
        let stored: Option<String> = self
            .connection
            .query_row(ASSET_METADATA_QUERY, [id.to_string()], |row| row.get(0))
            .optional()?;
        let asset: AssetRef =
            serde_json::from_str(stored.as_deref().ok_or(Error::AssetUnavailable)?)?;
        if !template && asset.bytes > MAX_CLIPBOARD_BYTES {
            return Err(Error::Limit);
        }
        AssetStore::open(&self.root, &self.connection, false)?.export(&asset, destination)
    }

    pub fn paste_clipboard(
        &mut self,
        request: EditRequest,
        attachments: Vec<ClipboardAttachment>,
        template: bool,
    ) -> Result<i64> {
        let Change::Paste { nodes, .. } = &request.change else {
            return Err(Error::Invalid("Clipboard files require a paste operation"));
        };
        let mut references = BTreeSet::new();
        for node in nodes {
            references.extend(clipboard_references(node)?);
        }
        if !template && attachments.len() > MAX_CLIPBOARD_FILES {
            return Err(Error::Limit);
        }
        let mut remaining = MAX_CLIPBOARD_BYTES;
        for attachment in &attachments {
            if !template {
                remaining = remaining
                    .checked_sub(attachment.asset.bytes)
                    .ok_or(Error::Limit)?;
            }
            if !references.remove(&attachment.asset.version_id) {
                return Err(Error::Invalid("Clipboard file has no matching object"));
            }
        }
        if template && !references.is_empty() {
            return Err(Error::AssetUnavailable);
        }
        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let result = (|| {
            let mut staged = Vec::new();
            let mut files = Vec::new();
            for attachment in attachments {
                let existing: Option<String> = self
                    .connection
                    .query_row(
                        ASSET_METADATA_QUERY,
                        [attachment.asset.version_id.to_string()],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(stored) = existing {
                    if serde_json::from_str::<AssetRef>(&stored)? != attachment.asset {
                        return Err(Error::AssetIntegrity);
                    }
                } else {
                    staged.push(store.prepare_clipboard_version(
                        &self.connection,
                        &attachment.source,
                        &attachment.asset,
                    )?);
                }
                files.push(attachment.asset);
            }
            files.sort_by_key(|asset| asset.version_id);
            self.apply_edit(
                request,
                |_| Err(Error::Invalid("Clipboard paste cannot extract text")),
                &staged,
                &files,
            )
        })();
        if result.is_err() {
            store.recover(&self.connection)?;
        }
        result
    }
}

pub(super) fn clipboard_references(node: &Node) -> Result<Vec<Uuid>> {
    Ok(match &node.content {
        Content::Asset { asset } => vec![asset.version_id],
        content if crate::reference_monitor::is_monitor(content) => {
            crate::reference_monitor::asset(content)?
                .into_iter()
                .map(|asset| asset.version_id)
                .collect()
        }
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == crate::scheme::TYPE_ID => crate::scheme::Document::decode(payload)?
            .elements
            .into_iter()
            .filter_map(|element| element.asset.map(|asset| asset.version_id))
            .collect(),
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } if type_id == GALLERY => crate::data_links::gallery(node)?
            .items
            .into_iter()
            .map(|item| item.version_id)
            .collect(),
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } if type_id == crate::dataset::TYPE_ID => {
            crate::dataset::Workbook::from_content(&node.content)?
                .assets()
                .map(|asset| asset.version_id)
                .collect()
        }
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } if type_id == crate::research::TYPE_ID => {
            crate::research::Document::from_content(&node.content)?
                .sources
                .iter()
                .flat_map(|source| &source.versions)
                .filter_map(|version| version.material.asset())
                .map(|asset| asset.version_id)
                .collect()
        }
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } if type_id == crate::editor::TYPE_ID => {
            let edit = crate::editor::Document::from_content(&node.content)?;
            edit.generated
                .iter()
                .map(|asset| asset.version_id)
                .chain(edit.batch.iter().map(|asset| asset.version_id))
                .chain(edit.recipe.iter().map(|recipe| recipe.source.version_id))
                .chain(
                    edit.exports.iter().flat_map(|export| {
                        [export.asset.version_id, export.recipe.source.version_id]
                    }),
                )
                .collect()
        }
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } if crate::workflow::produces_files(type_id) => {
            let document = crate::workflow::Document::from_content(&node.content)?;
            document
                .output
                .into_iter()
                .chain(document.archive)
                .chain(document.layout_imports)
                .map(|asset| asset.version_id)
                .collect()
        }
        content if crate::cinema::portal(content) => {
            let journal = crate::cinema::Journal::from_content(content)?;
            journal
                .sessions
                .iter()
                .flat_map(|session| session.assets())
                .map(|(item, _)| item.version_id)
                .chain(journal.patch.map(|item| item.version_id))
                .collect()
        }
        _ => Vec::new(),
    })
}
