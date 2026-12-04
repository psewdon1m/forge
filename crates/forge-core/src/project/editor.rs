use image::{DynamicImage, RgbaImage};
mod canvas;
pub(super) use canvas::{first_pipeline_asset, output_asset};

use super::*;
use crate::{
    assets::encode_image_preview,
    editor::{
        self, Document, Generator, Graph, MAX_EXPORTS, MAX_INPUT_BYTES, OutputFormat, Recipe,
        Selection, Transform,
    },
};

const MAX_TRANSFORMS: usize = 16;

#[derive(Clone, Serialize)]
enum RenderSource {
    Asset(AssetRef),
    Raw {
        asset: AssetRef,
        settings: editor::RawDevelop,
    },
    ExrPass {
        asset: AssetRef,
        pass: String,
    },
    Generator(Generator),
    Text {
        frame: editor::Frame,
        settings: editor::Text,
    },
    ShapeMask {
        frame: editor::Frame,
        settings: editor::ShapeMask,
    },
}

impl RenderSource {
    fn is_float(&self) -> bool {
        matches!(self, Self::Raw { .. } | Self::ExrPass { .. })
    }

    fn pixels(&self, db: &Connection, root: &Dir) -> Result<RgbaImage> {
        match self {
            Self::Asset(asset) => AssetStore::open(root, db, false)?.editor_pixels(asset),
            Self::Raw { .. } | Self::ExrPass { .. } => {
                Err(Error::Invalid("Use the float Pipeline render"))
            }
            Self::Generator(generator) => generator.pixels(),
            Self::Text { frame, settings } => settings.pixels(*frame),
            Self::ShapeMask { frame, settings } => settings.pixels(*frame),
        }
    }
}

fn validate_transforms(transforms: &[Transform]) -> Result<()> {
    if transforms.len() > MAX_TRANSFORMS {
        return Err(Error::Invalid(
            "A path supports up to sixteen Transform nodes",
        ));
    }
    for transform in transforms {
        transform.validate()?;
    }
    Ok(())
}

fn render_key(source: &RenderSource, transforms: &[Transform]) -> Result<Uuid> {
    Ok(render_version(&encode(&(
        "editor-transform-v1",
        source,
        transforms,
    ))?))
}

fn render_version(key: &[u8]) -> Uuid {
    let hash = Sha256::digest(key);
    let mut uuid = [0u8; 16];
    uuid.copy_from_slice(&hash[..16]);
    uuid[6] = (uuid[6] & 0x0f) | 0x80;
    uuid[8] = (uuid[8] & 0x3f) | 0x80;
    Uuid::from_bytes(uuid)
}

fn cache_pipeline_image(
    db: &Connection,
    root: &Dir,
    version: Uuid,
    name: &str,
    format: AssetFormat,
    render: impl FnOnce() -> Result<Vec<u8>>,
) -> Result<AssetRef> {
    let existing: Option<String> = db
        .query_row(ASSET_METADATA_QUERY, [version.to_string()], |row| {
            row.get(0)
        })
        .optional()?;
    if let Some(existing) = existing {
        return Ok(serde_json::from_str(&existing)?);
    }
    if !db.is_autocommit() {
        return Err(Error::Link(
            "EDITOR_RENDER",
            "Retry when the Editor output is ready",
        ));
    }
    let bytes = render()?;
    let store = AssetStore::open(root, db, true)?;
    store.recover(db)?;
    let asset = store.prepare_editor_render(db, version, name, format, &bytes)?;
    let result = (|| {
        let tx = db.unchecked_transaction()?;
        record_asset_version(&tx, &asset)?;
        tx.commit()?;
        Ok(asset)
    })();
    if result.is_err() {
        store.recover(db)?;
    }
    result
}

fn editor_input(space: &Space, id: Uuid) -> Option<&Node> {
    let link = space
        .links
        .iter()
        .find(|link| link.target.node_id == id && link.target.port_id == editor::INPUT_PORT)?;
    space
        .nodes
        .iter()
        .find(|node| node.id == link.source.node_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditorPreviewRequest {
    pub operation_id: Uuid,
    base_revision: i64,
    target_id: Uuid,
    graph: Graph,
    selection: Option<Selection>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditorExportRequest {
    pub operation_id: Uuid,
    base_revision: i64,
    target_id: Uuid,
    name: String,
    format: OutputFormat,
    repeat_version: Option<Uuid>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPreview {
    width: u32,
    height: u32,
    image: AssetPreview,
}

fn node(space: &Space, id: Uuid) -> Result<&Node> {
    space
        .nodes
        .iter()
        .find(|node| node.id == id)
        .ok_or(Error::Invalid("Open an Editor card in this project"))
}

fn recipe(
    db: &Connection,
    root: &Dir,
    space: &Space,
    id: Uuid,
    saved: &Document,
    selection: Option<&Selection>,
    graph: Graph,
) -> Result<Recipe> {
    let source = if let Some(selection) = selection {
        let (provider, link) = linked_source(space, id, selection.link_id)?;
        let collection = ManagedCollection::from_link(db, root, space, provider, link)?;
        check_source_revision(&collection.revision(), Some(&selection.source_revision))?;
        collection
            .version(db, selection.version_id)?
            .ok_or(Error::Link(
                "SOURCE_CHANGED",
                "The selected image is outside the connected source",
            ))?
    } else {
        saved
            .recipe
            .as_ref()
            .ok_or(Error::Invalid("Choose an input image"))?
            .source
            .clone()
    };
    let recipe = Recipe { source, graph };
    recipe.validate()?;
    Ok(recipe)
}

pub(super) fn apply(
    db: &Connection,
    root: &Dir,
    space: &mut Space,
    id: Uuid,
    selection: Option<Selection>,
    graph: Graph,
) -> Result<()> {
    let mut doc = Document::from_content(&node(space, id)?.content)?;
    doc.recipe = Some(recipe(
        db,
        root,
        &resolved_space(space),
        id,
        &doc,
        selection.as_ref(),
        graph,
    )?);
    set_document(space, id, &doc)
}

fn set_document(space: &mut Space, id: Uuid, doc: &Document) -> Result<()> {
    let target = space
        .nodes
        .iter_mut()
        .find(|node| node.id == id)
        .ok_or(Error::Invalid("Open an Editor card in this project"))?;
    doc.save(&mut target.content)
}

pub(super) fn save_canvas(space: &mut Space, id: Uuid, canvas: scheme::Document) -> Result<()> {
    let mut doc = Document::from_content(&node(space, id)?.content)?;
    doc.canvas = Some(canvas);
    doc.generated = None;
    set_document(space, id, &doc)?;
    space.validate()
}

impl Project {
    pub fn pipeline_source_info(
        &self,
        node_id: Uuid,
        version_id: Uuid,
    ) -> Result<serde_json::Value> {
        let asset = self.asset_details(node_id, version_id)?;
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        match asset.format {
            AssetFormat::Raw => Ok(serde_json::json!({"raw": store.raw_profile(&asset)?})),
            AssetFormat::Exr => Ok(serde_json::json!({"exr": store.exr_catalog(&asset)?})),
            _ => Ok(serde_json::json!({})),
        }
    }

    pub fn editor_image_dimensions(&self, node_id: Uuid, version_id: Uuid) -> Result<[u32; 2]> {
        let asset = self.asset_details(node_id, version_id)?;
        if !editor::accepts_format(asset.format) {
            return Err(Error::AssetUnavailable);
        }
        AssetStore::open(&self.root, &self.connection, false)?.editor_dimensions(&asset)
    }

    pub(super) fn warm_editor_source(&self, request: &EditRequest) -> Result<()> {
        let (source, selection) = match &request.change {
            Change::Connect { source, target, .. }
                if source.port_id == editor::OUTPUT_PORT && target.port_id == "files" =>
            {
                (Some(source.node_id), None)
            }
            Change::EditEditor {
                id,
                selection: Some(selection),
                ..
            } => (None, Some((*id, selection.link_id))),
            _ => return Ok(()),
        };
        let (space, revision, _) = self.read_data_head()?;
        if revision != request.base_revision {
            return Ok(());
        }
        let source = source
            .and_then(|id| space.nodes.iter().find(|node| node.id == id))
            .or_else(|| {
                selection.and_then(|(id, link)| {
                    linked_source(&space, id, link).ok().map(|(node, _)| node)
                })
            });
        if let Some(node) = source
            && matches!(&node.content, Content::Portal { type_id, .. } if type_id == editor::TYPE_ID)
        {
            output_asset(&self.connection, &self.root, &space, node.id)?;
        }
        Ok(())
    }
}

fn render(
    store: &AssetStore,
    recipe: &Recipe,
    mut checkpoint: impl FnMut() -> Result<()>,
) -> Result<RgbaImage> {
    recipe.validate()?;
    let mut bytes = Vec::with_capacity(recipe.source.bytes.min(MAX_INPUT_BYTES) as usize);
    store.copy_verified_with_checkpoint(&recipe.source, &mut bytes, &mut checkpoint)?;
    editor::render(recipe, &bytes, checkpoint)
}

fn output_name(stem: &str, format: AssetFormat) -> Result<String> {
    let stem = stem.trim();
    let reserved = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        reserved.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (reserved.starts_with("COM") || reserved.starts_with("LPT"))
        && reserved[3..].chars().count() == 1
        && reserved[3..]
            .chars()
            .any(|ch| matches!(ch, '1'..='9' | '¹' | '²' | '³'));
    if stem.is_empty()
        || stem.chars().count() > 96
        || stem.ends_with('.')
        || device
        || stem.chars().any(char::is_control)
        || stem.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
    {
        return Err(Error::Invalid("Enter a printable filename without a path"));
    }
    Ok(format!("{stem}.{}", format.suffix()))
}

impl Project {
    pub fn editor_preview(
        &self,
        request: &EditorPreviewRequest,
        mut observe: impl FnMut(AnalysisPhase) -> Result<()>,
    ) -> Result<EditorPreview> {
        if request.operation_id.is_nil() {
            return Err(Error::Invalid("Provide a valid preview operation ID"));
        }
        observe(AnalysisPhase::Working)?;
        let (space, revision, _) = self.read_data_head()?;
        if revision != request.base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        let doc = Document::from_content(&node(&space, request.target_id)?.content)?;
        let recipe = recipe(
            &self.connection,
            &self.root,
            &space,
            request.target_id,
            &doc,
            request.selection.as_ref(),
            request.graph.clone(),
        )?;
        let store = AssetStore::open(&self.root, &self.connection, false)
            .map_err(|_| Error::AssetIntegrity)?;
        let pixels = render(&store, &recipe, || observe(AnalysisPhase::Working))?;
        let (width, height) = pixels.dimensions();
        let image = encode_image_preview(DynamicImage::ImageRgba8(pixels))?;
        observe(AnalysisPhase::Committing)?;
        Ok(EditorPreview {
            width,
            height,
            image,
        })
    }

    pub fn editor_export(
        &mut self,
        request: &EditorExportRequest,
        mut observe: impl FnMut(AnalysisPhase) -> Result<()>,
    ) -> Result<ImportResult> {
        if request.operation_id.is_nil() || request.base_revision < 0 {
            return Err(Error::Invalid("Invalid Editor export request"));
        }
        let operation = request.operation_id.to_string();
        let fingerprint = digest(&encode(&("editorExport", request))?);
        if let Some(saved) = batch_replay(&self.connection, &operation, &fingerprint)? {
            return Ok(saved);
        }
        if self
            .connection
            .query_row(
                "SELECT 1 FROM revisions WHERE operation_id=?1",
                [&operation],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(Error::Invalid(
                "Operation ID already used for another request",
            ));
        }
        let format = request.format.format();
        let name = output_name(&request.name, format)?;
        observe(AnalysisPhase::Working)?;
        let (mut space, head, _) = self.read_head()?;
        if head != request.base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let target = node(&space, request.target_id)?;
        let bottom = space
            .nodes
            .iter()
            .filter(|node| (node.position.x - target.position.x).abs() < 250.0)
            .fold(target.position.y, |bottom, node| {
                bottom.max(node.position.y)
            });
        let position = Position {
            x: target.position.x,
            y: (bottom + 155.0).min(1_000_000.0),
        };
        let mut doc = Document::from_content(&target.content)?;
        let recipe = match request.repeat_version {
            Some(version) => doc
                .exports
                .iter()
                .find(|entry| entry.asset.version_id == version)
                .map(|entry| entry.recipe.clone()),
            None => doc.recipe.clone(),
        }
        .ok_or(Error::Invalid(
            "Save a recipe or choose an available export",
        ))?;
        let store = AssetStore::open(&self.root, &self.connection, false)
            .map_err(|_| Error::AssetIntegrity)?;
        store.recover(&self.connection)?;
        let pixels = render(&store, &recipe, || observe(AnalysisPhase::Working))?;
        let bytes =
            editor::encode_output(pixels, request.format, || observe(AnalysisPhase::Working))?;
        let asset =
            store.prepare_generated_image(&self.connection, name, format, &bytes, || {
                observe(AnalysisPhase::Working)
            })?;
        let finish = (|| {
            doc.exports.insert(
                0,
                editor::Export {
                    asset: asset.clone(),
                    recipe,
                },
            );
            doc.exports.truncate(MAX_EXPORTS);
            set_document(&mut space, request.target_id, &doc)?;
            let node_id = Uuid::new_v4();
            space.nodes.push(Node {
                id: node_id,
                label: asset.name.clone(),
                position,
                size: None,
                color: None,
                content: Content::Asset {
                    asset: asset.clone(),
                },
            });
            space.validate()?;
            observe(AnalysisPhase::Committing)?;
            let tx = self
                .connection
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let current: i64 =
                tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
            if current != head {
                return Err(Error::StaleRevision { current });
            }
            record_asset_version(&tx, &asset)?;
            validate_asset_refs(&tx, &space)?;
            let revision = head.checked_add(1).ok_or(Error::Limit)?;
            append_revision(
                &tx,
                revision,
                &space,
                &operation,
                &fingerprint,
                "editorExport",
                Navigation {
                    undo: Some(head),
                    redo: None,
                },
            )?;
            let response = ImportResult {
                revision,
                items: vec![ImportItem {
                    name: asset.name.clone(),
                    asset: Some(asset),
                    node_id: Some(node_id),
                    error_code: None,
                    message: None,
                }],
            };
            tx.execute("INSERT INTO asset_import_batches(operation_id, request_digest, response) VALUES (?1, ?2, ?3)",
                params![operation, fingerprint, encode(&response)?])?;
            tx.commit()?;
            Ok(response)
        })();
        if finish.is_err() {
            store.recover(&self.connection)?;
        }
        finish
    }
}
