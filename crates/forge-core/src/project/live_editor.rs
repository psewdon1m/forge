use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorInput {
    pub node_id: Uuid,
    pub asset: AssetRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipe: Option<serde_json::Value>,
}

pub(super) struct Output {
    input: Uuid,
    path: PathBuf,
    asset: AssetRef,
}

pub(super) fn input(space: &Space, id: Uuid) -> Option<(Uuid, &AssetRef)> {
    if !space.nodes.iter().any(|node| {
        node.id == id
            && matches!(&node.content,
        Content::Portal { type_id, .. } if type_id == crate::workflow::EDITOR)
    }) {
        return None;
    }
    let link = space
        .links
        .iter()
        .find(|link| link.target.node_id == id && link.target.port_id == "files")?;
    let node = space
        .nodes
        .iter()
        .find(|node| node.id == link.source.node_id)?;
    let Content::Asset { asset } = &node.content else {
        return None;
    };
    crate::workflow::editor_format(asset.format).then_some((node.id, asset))
}

impl Project {
    pub fn live_editor_table(
        &self,
        id: Uuid,
        version: Uuid,
        file: &Path,
    ) -> Result<crate::dataset::Workbook> {
        let source = self.live_editor_input(id)?.asset;
        if source.version_id != version || !source.format.is_table() {
            return Err(Error::Link("SOURCE_CHANGED", "The Editor input changed"));
        }
        let title = Path::new(&source.name)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("Table");
        crate::dataset::table_file(crate::assets::open_source(file)?, source.format, title)
    }

    pub fn write_live_editor_table(
        &self,
        id: Uuid,
        version: Uuid,
        mut workbook: crate::dataset::Workbook,
        edit: crate::dataset::WorkbookEdit,
        destination: &Path,
    ) -> Result<crate::dataset::Workbook> {
        let source = self.live_editor_input(id)?.asset;
        if source.version_id != version || !source.format.is_table() {
            return Err(Error::Link("SOURCE_CHANGED", "The Editor input changed"));
        }
        workbook.apply_edit(edit)?;
        crate::assets::publish_export(destination, |output| match source.format {
            AssetFormat::Xlsx => workbook.export_xlsx(output),
            AssetFormat::Csv => workbook.export_sheet(0, crate::dataset::Delimiter::Comma, output),
            _ => workbook.export_sheet(0, crate::dataset::Delimiter::Tab, output),
        })?;
        Ok(workbook)
    }

    pub fn live_editor_input(&self, id: Uuid) -> Result<EditorInput> {
        let (space, _, _) = self.read_data_head()?;
        let (node_id, asset) =
            input(&space, id).ok_or(Error::Invalid("Connect one supported file to Editor"))?;
        let recipe = if asset.format == AssetFormat::Py
            || crate::workflow::editor_media_kind(asset.format).is_some()
        {
            let recipe: Option<String> = self
                .connection
                .query_row(
                    "SELECT recipe FROM editor_drafts WHERE node_id=?1 AND source_version=?2",
                    params![id.to_string(), asset.version_id.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            recipe.as_deref().map(serde_json::from_str).transpose()?
        } else {
            None
        };
        Ok(EditorInput {
            node_id,
            asset: asset.clone(),
            preset: space
                .nodes
                .iter()
                .find(|node| node.id == id)
                .and_then(|node| crate::workflow::editor_preset(&node.content, asset.format)),
            recipe,
        })
    }

    pub fn save_live_editor_draft(
        &self,
        id: Uuid,
        version: Uuid,
        recipe: &serde_json::Value,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        let (_, asset) = input(&space, id)
            .filter(|(_, asset)| asset.version_id == version)
            .ok_or(Error::Link("SOURCE_CHANGED", "The Editor input changed"))?;
        if crate::workflow::editor_media_kind(asset.format).is_none() || !recipe.is_object() {
            return Err(Error::Invalid("Choose a photo or video draft"));
        }
        let recipe = serde_json::to_string(recipe)?;
        if recipe.len() > 128 * 1024 {
            return Err(Error::Invalid("The Editor draft exceeds its size limit"));
        }
        self.store_editor_draft(id, version, &recipe)
    }

    fn store_editor_draft(&self, id: Uuid, version: Uuid, recipe: &str) -> Result<()> {
        self.connection.execute(
            "INSERT INTO editor_drafts(node_id, source_version, recipe) VALUES (?1, ?2, ?3)
             ON CONFLICT(node_id) DO UPDATE SET source_version=excluded.source_version, recipe=excluded.recipe",
            params![id.to_string(), version.to_string(), recipe],
        )?;
        Ok(())
    }

    pub fn set_live_editor_output(
        &mut self,
        id: Uuid,
        version: Uuid,
        file: Option<PathBuf>,
    ) -> Result<AssetRef> {
        let source = self.live_editor_input(id)?.asset;
        if source.version_id != version {
            return Err(Error::Link("SOURCE_CHANGED", "The Editor input changed"));
        }
        let Some(path) = file else {
            self.editor_outputs.remove(&id);
            return Ok(source);
        };
        if AssetFormat::from_path(&path)? != source.format {
            return Err(Error::Invalid("The output must retain the input format"));
        }
        let mut file = crate::assets::open_source(&path)?;
        let mut remaining = u64::MAX;
        let (bytes, sha256) = crate::assets::copy_and_hash_progress(
            &mut file,
            &mut std::io::sink(),
            &mut remaining,
            |_| Ok(()),
        )?;
        if source.format == AssetFormat::Py {
            // Keep code with this editor and input version, independent of the temporary output file.
            if bytes > crate::assets::MAX_EDIT_TEXT_BYTES as u64 {
                return Err(Error::Invalid("Python editing supports up to 256 KiB"));
            }
            let text = std::fs::read_to_string(&path)?;
            let recipe = serde_json::to_string(&serde_json::json!({ "python": text }))?;
            self.store_editor_draft(id, version, &recipe)?;
        }
        if sha256 == source.sha256 {
            self.editor_outputs.remove(&id);
            return Ok(source);
        }
        let asset = AssetRef {
            asset_id: id,
            version_id: Uuid::new_v4(),
            bytes,
            sha256,
            ..source
        };
        self.editor_outputs.insert(
            id,
            Output {
                input: version,
                path,
                asset: asset.clone(),
            },
        );
        Ok(asset)
    }

    pub(super) fn live_editor_asset(&self, space: &Space, id: Uuid) -> Option<AssetRef> {
        let (_, asset) = input(space, id)?;
        match self.editor_outputs.get(&id) {
            Some(output) if output.input == asset.version_id => Some(output.asset.clone()),
            _ => Some(asset.clone()),
        }
    }

    pub fn export_live_editor_photo(
        &self,
        id: Uuid,
        version: Uuid,
        output_version: Uuid,
        destination: &Path,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        if input(&space, id).is_none_or(|(_, asset)| asset.version_id != version) {
            return Err(Error::Link("SOURCE_CHANGED", "The Editor input changed"));
        }
        let asset = self
            .live_editor_asset(&space, id)
            .filter(|asset| {
                asset.version_id == output_version && crate::data_links::is_image(asset.format)
            })
            .ok_or(Error::AssetUnavailable)?;
        self.export_source_for_viewing(SourceFile::Managed(asset), destination)
    }

    pub(super) fn verify_generated_asset(
        &self,
        asset: &AssetRef,
        destination: &mut impl Write,
        limit: u64,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<bool> {
        let Some(mut file) = self.open_generated_asset(asset)? else {
            return Ok(false);
        };
        verify_output(asset, &mut file, destination, limit, &mut checkpoint)?;
        Ok(true)
    }

    pub(super) fn open_generated_asset(&self, asset: &AssetRef) -> Result<Option<File>> {
        let editor = self
            .editor_outputs
            .get(&asset.asset_id)
            .filter(|entry| &entry.asset == asset)
            .map(|output| crate::assets::open_source(&output.path).map(cap_std::fs::File::into_std))
            .transpose()?;
        if editor.is_some() {
            return Ok(editor);
        }
        if let Some(file) = self.open_dataset_csv_asset(asset)? {
            return Ok(Some(file));
        }
        match self.open_cleaner_asset(asset)? {
            Some(file) => Ok(Some(file)),
            None => match self.open_redaction_asset(asset)? {
                Some(file) => Ok(Some(file)),
                None => self.open_semantic_asset(asset),
            },
        }
    }

    pub(super) fn open_verified_generated_asset(
        &self,
        asset: &AssetRef,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<File>> {
        use std::io::Seek;

        let Some(mut file) = self.open_generated_asset(asset)? else {
            return Ok(None);
        };
        verify_output(
            asset,
            &mut file,
            &mut std::io::sink(),
            asset.bytes,
            checkpoint,
        )?;
        file.rewind()?;
        Ok(Some(file))
    }
}

fn verify_output(
    asset: &AssetRef,
    file: &mut File,
    output: &mut impl Write,
    limit: u64,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<()> {
    if asset.bytes > limit {
        return Err(Error::Limit);
    }
    let mut remaining = asset.bytes;
    let (bytes, sha256) =
        crate::assets::copy_and_hash_progress(file, output, &mut remaining, |_| checkpoint())?;
    if bytes != asset.bytes || sha256 != asset.sha256 {
        return Err(Error::AssetIntegrity);
    }
    Ok(())
}
