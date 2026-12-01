use super::*;
use crate::assets::AssetLocations;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportTarget {
    node_id: Uuid,
    scheme_id: Option<Uuid>,
    version_id: Uuid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedAssetSource {
    #[serde(flatten)]
    target: ImportTarget,
    asset_id: Uuid,
    relative_path: Option<String>,
    sha256: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshImportedAssets {
    source: PathBuf,
    targets: Vec<ImportTarget>,
    base_revision: i64,
}

impl Project {
    pub fn imported_asset_sources(
        &self,
        known_revision: Option<i64>,
    ) -> Result<Option<(i64, Vec<ImportedAssetSource>)>> {
        if let Some(known) = known_revision {
            let current: i64 =
                self.connection
                    .query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
            if current == known {
                return Ok(None);
            }
        }
        let (space, revision, _) = self.read_head()?;
        let locations = AssetLocations::load(&self.connection)?;
        let mut output = Vec::new();
        let mut add = |node_id, scheme_id, asset: &AssetRef| {
            let storage = locations.path(asset);
            let relative_path = (!storage.starts_with("assets/")).then_some(storage);
            output.push(ImportedAssetSource {
                target: ImportTarget {
                    node_id,
                    scheme_id,
                    version_id: asset.version_id,
                },
                asset_id: asset.asset_id,
                relative_path,
                sha256: asset.sha256.clone(),
            });
        };
        for node in &space.nodes {
            if let Content::Asset { asset } = &node.content {
                add(node.id, None, asset);
            } else if let Ok(payload) = scheme::Document::payload(&node.content) {
                for element in scheme::Document::decode(payload)?.elements {
                    if let Some(asset) = &element.asset {
                        add(element.id, Some(node.id), asset);
                    }
                }
            }
        }
        Ok(Some((revision, output)))
    }

    pub fn refresh_imported_assets(
        &mut self,
        request: RefreshImportedAssets,
    ) -> Result<Option<AssetRef>> {
        if request.targets.is_empty() || request.targets.len() > 25_000 {
            return Err(Error::Invalid("Choose imported file cards to refresh"));
        }
        let (mut space, head, _) = self.read_head()?;
        if head != request.base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let mut targets = request.targets.iter();
        let first = targets.next().ok_or(Error::AssetUnavailable)?;
        let mut schemes = BTreeMap::new();
        let previous = target_asset(&mut space, &mut schemes, first)?.clone();
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        store.recover(&self.connection)?;
        let finish = (|| {
            let asset = store.prepare_import_refresh(
                &self.connection,
                &self.canonical_root,
                &request.source,
                &previous,
            )?;
            // Another card can still refer to an older version of the same source.
            let next = asset.as_ref().unwrap_or(&previous);
            let mut changed = asset.is_some();
            *target_asset(&mut space, &mut schemes, first)? = next.clone();
            for target in targets {
                let current = target_asset(&mut space, &mut schemes, target)?;
                if current.format != next.format {
                    return Err(Error::Invalid("The source format changed"));
                }
                if current.sha256 != next.sha256 {
                    *current = next.clone();
                    changed = true;
                }
            }
            if !changed {
                return Ok(None);
            }
            for (id, document) in schemes {
                document.store(&mut space.node_mut(id)?.content)?;
            }
            space.validate()?;
            let tx = self
                .connection
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let current: i64 =
                tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
            if current != head {
                return Err(Error::StaleRevision { current });
            }
            if let Some(asset) = &asset {
                record_asset_version(&tx, asset)?;
            }
            validate_asset_refs(&tx, &space)?;
            let revision = head.checked_add(1).ok_or(Error::Limit)?;
            append_revision(
                &tx,
                revision,
                &space,
                &Uuid::new_v4().to_string(),
                &digest(&encode(&request)?),
                "refreshImportedAssets",
                Navigation {
                    undo: Some(head),
                    redo: None,
                },
            )?;
            tx.commit()?;
            Ok(Some(next.clone()))
        })();
        if finish.is_err() {
            store.recover(&self.connection)?;
        }
        finish
    }
}

fn target_asset<'a>(
    space: &'a mut Space,
    schemes: &'a mut BTreeMap<Uuid, scheme::Document>,
    target: &ImportTarget,
) -> Result<&'a mut AssetRef> {
    let asset = if let Some(id) = target.scheme_id {
        let document = match schemes.entry(id) {
            std::collections::btree_map::Entry::Vacant(entry) => {
                entry.insert(load_scheme(space, id)?)
            }
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
        };
        document
            .elements
            .iter_mut()
            .find(|element| element.id == target.node_id)
            .and_then(|element| element.asset.as_mut())
    } else if let Content::Asset { asset } = &mut space.node_mut(target.node_id)?.content {
        Some(asset)
    } else {
        None
    };
    asset
        .filter(|asset| asset.version_id == target.version_id)
        .ok_or(Error::AssetUnavailable)
}
