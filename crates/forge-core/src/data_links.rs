use std::{
    borrow::Cow,
    collections::{HashMap, HashSet, VecDeque},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{AssetFormat, Content, Error, Node, Result};

pub const GALLERY: &str = "forge.gallery";
pub const PALETTE: &str = "forge.palette";
pub const METADATA: &str = "forge.metadata";
pub const COMPARISON: &str = "forge.comparison";
pub(crate) const JUNCTION: &str = "forge.junction";
pub(crate) const POOL: &str = "forge.pool";
const MAX_LINKS: usize = 50_000;
const MAX_ITEMS: usize = 5_000;

pub(crate) fn metadata_details_enabled(content: &Content) -> bool {
    matches!(content, Content::Portal { type_id, schema_version: 1, payload, .. }
        if type_id == METADATA && serde_json::from_str::<serde_json::Value>(payload)
            .ok().and_then(|value| value["privateData"].as_bool()) == Some(true))
}

pub(crate) fn set_metadata_details(content: &mut Content, detailed: bool) -> Result<()> {
    let Content::Portal {
        type_id,
        schema_version: 1,
        payload,
        ..
    } = content
    else {
        return Err(Error::Invalid("Expected a Metadata Inspection node"));
    };
    if type_id != METADATA {
        return Err(Error::Invalid("Expected a Metadata Inspection node"));
    }
    let mut settings: serde_json::Map<String, serde_json::Value> = serde_json::from_str(payload)?;
    if detailed {
        settings.insert("privateData".into(), true.into());
    } else {
        settings.remove("privateData");
    }
    *payload = serde_json::to_string(&settings)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
pub enum DataType {
    FileCollection,
    ImageCollection,
    TextContent,
    ColorPalette,
    MetadataCollection,
    ComparisonResult,
    ChecklistCompletionRecords,
    TabularData,
    TableSource,
    GraphData,
    ResearchSources,
    EvidenceData,
    ResearchContext,
    CalendarRecords,
    CalendarTasks,
    CalendarSchedules,
    LinkCollection,
    Signal,
    ExportPath,
}

const POOL_TYPES: &[DataType] = &[
    DataType::FileCollection,
    DataType::ImageCollection,
    DataType::TextContent,
    DataType::TableSource,
    DataType::TabularData,
    DataType::GraphData,
    DataType::ColorPalette,
    DataType::MetadataCollection,
    DataType::ChecklistCompletionRecords,
    DataType::CalendarRecords,
    DataType::LinkCollection,
];

fn poolable(kind: DataType) -> bool {
    POOL_TYPES.contains(&kind)
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkPort {
    pub node_id: Uuid,
    pub port_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AccessMode {
    ReadOnly,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DataLink {
    pub id: Uuid,
    pub source: LinkPort,
    pub target: LinkPort,
    pub data_type: DataType,
    pub contract_version: u32,
    pub access: AccessMode,
}

pub(crate) fn junction_type(content: &Content) -> Option<DataType> {
    match content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == JUNCTION => serde_json::from_str(payload).ok(),
        _ => None,
    }
}

pub(crate) fn pool_type(content: &Content) -> Option<DataType> {
    match content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == POOL => serde_json::from_str::<Option<DataType>>(payload)
            .ok()
            .flatten(),
        _ => None,
    }
}

fn is_pool_output(content: &Content, port: &str) -> bool {
    port == "out" && portal_type(content) == Some(POOL)
}

fn provides(content: &Content, port: &str, kind: DataType) -> bool {
    if is_pool_output(content, port) {
        poolable(kind)
    } else {
        output(content, port) == Some(kind)
    }
}

fn pool_output_type(
    nodes: &[Node],
    links: &[DataLink],
    source: Uuid,
    target: &Content,
    port: &str,
) -> Option<DataType> {
    if let Some(kind) = junction_type(target) {
        return poolable(kind).then_some(kind);
    }
    match (portal_type(target), port) {
        (Some(crate::web_sources::TYPE_ID | crate::web_sources::INSPECTION), "links") => {
            return Some(DataType::LinkCollection);
        }
        (Some(kind), "files") if crate::file_filter::Filter::from_type(kind).is_some() => {
            return Some(DataType::FileCollection);
        }
        (Some(crate::dataset::TYPE_ID), "data") | (Some(POOL), "assets") => {
            return Some(DataType::FileCollection);
        }
        _ => {}
    }
    let compatible = || {
        POOL_TYPES
            .iter()
            .copied()
            .filter(|kind| input(target, port, *kind).is_some())
    };
    let first = compatible().next()?;
    if compatible().nth(1).is_none() {
        return Some(first);
    }

    let known: HashMap<_, _> = nodes.iter().map(|node| (node.id, &node.content)).collect();
    let resolved = resolved_links(nodes, links);
    let mut inputs = HashMap::<_, Vec<_>>::new();
    for link in resolved
        .iter()
        .filter(|link| link.target.port_id == "assets")
    {
        inputs.entry(link.target.node_id).or_default().push(link);
    }
    let mut pending = vec![source];
    let mut visited = HashSet::new();
    let mut available = Vec::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) {
            continue;
        }
        for link in inputs.get(&id).into_iter().flatten() {
            let Some(content) = known.get(&link.source.node_id) else {
                continue;
            };
            if is_pool_output(content, &link.source.port_id) {
                pending.push(link.source.node_id);
                continue;
            }
            available.push(link.data_type);
            if let Content::Asset { asset } = content {
                available.push(DataType::FileCollection);
                if matches!(asset.format, AssetFormat::Txt | AssetFormat::Md) {
                    available.push(DataType::TextContent);
                }
            } else if link.data_type == DataType::ImageCollection {
                available.push(DataType::FileCollection);
            }
        }
    }
    compatible()
        .find(|kind| available.contains(kind))
        .or(Some(first))
}

fn editor_video_input(nodes: &[Node], links: &[DataLink], id: Uuid) -> bool {
    links
        .iter()
        .find(|link| link.target.node_id == id && link.target.port_id == "files")
        .and_then(|link| nodes.iter().find(|node| node.id == link.source.node_id))
        .is_some_and(|node| {
            matches!(&node.content, Content::Asset { asset } if crate::video::is_video(asset.format))
        })
}

/// Resolve each connected destination to the original output, retaining the destination wire's ID.
pub(crate) fn resolved_links<'a>(nodes: &[Node], links: &'a [DataLink]) -> Cow<'a, [DataLink]> {
    let junctions: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(JUNCTION))
        .map(|node| node.id)
        .collect();
    let signal_endpoints: HashSet<_> = links
        .iter()
        .filter(|link| link.data_type == DataType::Signal)
        .flat_map(|link| [link.source.node_id, link.target.node_id])
        .collect();
    let inactive_editors: HashSet<_> = nodes
        .iter()
        .filter(|node| {
            signal_endpoints.contains(&node.id)
                && portal_type(&node.content) == Some(crate::workflow::EDITOR)
                && !editor_video_input(nodes, links, node.id)
        })
        .map(|node| node.id)
        .collect();
    if junctions.is_empty() && inactive_editors.is_empty() {
        return Cow::Borrowed(links);
    }
    let mut branches = HashMap::<Uuid, Vec<Uuid>>::new();
    let mut origins = HashMap::<Uuid, &DataLink>::new();
    let mut queue = VecDeque::new();
    for link in links
        .iter()
        .filter(|link| junctions.contains(&link.target.node_id))
    {
        let target = link.target.node_id;
        if junctions.contains(&link.source.node_id) {
            branches
                .entry(link.source.node_id)
                .or_default()
                .push(target);
        } else {
            origins.insert(target, link);
            queue.push_back(target);
        }
    }
    while let Some(id) = queue.pop_front() {
        let origin = origins[&id];
        for &branch in branches.get(&id).into_iter().flatten() {
            if let std::collections::hash_map::Entry::Vacant(entry) = origins.entry(branch) {
                entry.insert(origin);
                queue.push_back(branch);
            }
        }
    }
    Cow::Owned(
        links
            .iter()
            .filter_map(|link| {
                if junctions.contains(&link.target.node_id) {
                    return None;
                }
                let mut link = link.clone();
                if junctions.contains(&link.source.node_id) {
                    let origin = origins.get(&link.source.node_id)?;
                    link.source = origin.source.clone();
                    link.data_type = origin.data_type;
                }
                if link.data_type == DataType::Signal
                    && (inactive_editors.contains(&link.source.node_id)
                        || inactive_editors.contains(&link.target.node_id))
                {
                    return None;
                }
                Some(link)
            })
            .collect(),
    )
}

pub(crate) fn has_dataset_destination(links: &[DataLink], source: Uuid, target: Uuid) -> bool {
    links.iter().any(|link| {
        link.data_type == DataType::TableSource
            && link.source.node_id == source
            && link.target.node_id == target
            && link.source.port_id == "data"
            && link.target.port_id == "data"
    })
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GalleryItem {
    pub asset_id: Uuid,
    pub version_id: Uuid,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Gallery {
    pub items: Vec<GalleryItem>,
}

impl Gallery {
    pub fn decode(payload: &str) -> Result<Self> {
        let gallery: Self =
            serde_json::from_str(payload).map_err(|_| Error::Invalid("Invalid Gallery payload"))?;
        gallery.validate()?;
        Ok(gallery)
    }

    pub fn validate(&self) -> Result<()> {
        let mut ids = HashSet::new();
        if self.items.len() > MAX_ITEMS
            || self.items.iter().any(|item| {
                item.asset_id.is_nil() || item.version_id.is_nil() || !ids.insert(item.asset_id)
            })
        {
            return Err(Error::Invalid(
                "Gallery requires unique images and supports up to 5000 entries",
            ));
        }
        Ok(())
    }

    pub fn revision(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(b"forge.gallery.v1");
        for item in &self.items {
            hash.update(item.asset_id.as_bytes());
            hash.update(item.version_id.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }
}

pub fn is_image(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Png
            | AssetFormat::Jpeg
            | AssetFormat::Webp
            | AssetFormat::Gif
            | AssetFormat::Exr
            | AssetFormat::Raw
            | AssetFormat::Tiff
            | AssetFormat::Heic
            | AssetFormat::Avif
            | AssetFormat::Psd
            | AssetFormat::Psb
    )
}

pub(crate) fn is_gallery_media(format: AssetFormat) -> bool {
    is_image(format) || format.is_vector() || crate::video::is_video(format)
}

fn portal_type(content: &Content) -> Option<&str> {
    match content {
        Content::Portal {
            type_id,
            schema_version: 1,
            ..
        } => Some(type_id),
        _ => None,
    }
}

pub(crate) fn gallery(node: &Node) -> Result<Gallery> {
    match &node.content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == GALLERY => Gallery::decode(payload),
        _ => Err(Error::Invalid("Open a Gallery in this project")),
    }
}

pub(crate) fn set_gallery(node: &mut Node, gallery: &Gallery) -> Result<()> {
    gallery.validate()?;
    match &mut node.content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == GALLERY => {
            *payload = serde_json::to_string(gallery)?;
            Ok(())
        }
        _ => Err(Error::Invalid("Open a Gallery in this project")),
    }
}

fn output(content: &Content, port: &str) -> Option<DataType> {
    if let Some(filter) = crate::file_filter::Filter::from_content(content) {
        return filter.provides(port).then_some(DataType::FileCollection);
    }
    if portal_type(content) == Some(POOL) {
        return match port {
            "out" => pool_type(content),
            "count" | "totalSize" => Some(DataType::TextContent),
            _ => None,
        };
    }
    if port == "out" && portal_type(content) == Some(JUNCTION) {
        return junction_type(content);
    }
    match (content, port) {
        (Content::Asset { .. }, "files") => Some(DataType::FileCollection),
        (Content::Asset { asset }, "data") if asset.format.is_table() => {
            Some(DataType::TableSource)
        }
        (Content::Asset { asset }, "images") if is_image(asset.format) => {
            Some(DataType::ImageCollection)
        }
        (Content::Asset { asset }, "text")
            if matches!(asset.format, AssetFormat::Txt | AssetFormat::Md) =>
        {
            Some(DataType::TextContent)
        }
        (Content::Note { .. }, "text") => Some(DataType::TextContent),
        _ => match (portal_type(content), port) {
            (Some("forge.development"), "signal") => Some(DataType::Signal),
            (Some("forge.rag"), "context") => Some(DataType::ResearchContext),
            (Some("forge.development" | "forge.study" | "forge.agent"), "data")
            | (Some("forge.study" | "forge.agent"), "text" | "files")
            | (Some("forge.study"), "findings")
            | (Some("forge.agent"), "report") => Some(DataType::EvidenceData),
            (Some(GALLERY), "files") => Some(DataType::FileCollection),
            (Some(GALLERY), "imageCount" | "totalSize") => Some(DataType::TextContent),
            (Some(crate::directory::DIRECTORY_TYPE), "files") => Some(DataType::FileCollection),
            (Some(crate::directory::DIRECTORY_TYPE), "path") => Some(DataType::ExportPath),
            (Some(crate::directory::DIRECTORY_TYPE), "fileCount" | "folderSize") => {
                Some(DataType::TextContent)
            }
            (Some(GALLERY), "images")
            | (Some(crate::reference_monitor::TYPE_ID), crate::reference_monitor::PORT) => {
                Some(DataType::ImageCollection)
            }
            (Some(crate::editor::TYPE_ID), "batch") => Some(DataType::FileCollection),
            (Some(crate::cinema::TYPE_ID), "batch" | "patch") => Some(DataType::FileCollection),
            (Some(crate::cinema::TYPE_ID), "signal") => Some(DataType::Signal),
            (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT) => {
                Some(DataType::ImageCollection)
            }
            (Some(PALETTE), "palette") => Some(DataType::ColorPalette),
            (Some(crate::web_sources::INSPECTION), "report") => Some(DataType::MetadataCollection),
            (Some(METADATA), "metadata") => Some(DataType::MetadataCollection),
            (Some(kind), "data") if crate::workflow::privacy_producer(kind) => {
                Some(DataType::MetadataCollection)
            }
            (Some(COMPARISON), "comparison") => Some(DataType::ComparisonResult),
            (Some(crate::checklist::CHECKLIST_TYPE), "text") => Some(DataType::TextContent),
            (Some(crate::checklist::CHECKLIST_TYPE), "completions") => {
                Some(DataType::ChecklistCompletionRecords)
            }
            (Some(crate::dataset::TYPE_ID), "rows") => Some(DataType::TabularData),
            (Some(crate::dataset::TYPE_ID), "files") => Some(DataType::FileCollection),
            (Some(crate::dataset::TYPE_ID), "signal") => Some(DataType::Signal),
            (Some(crate::intelligent::TYPE_ID), "data") => Some(DataType::TableSource),
            (Some(crate::scheme::TYPE_ID), "graph") => Some(DataType::GraphData),
            (Some(crate::scheme::TYPE_ID), "text") => Some(DataType::TextContent),
            (Some(crate::site::TYPE_ID), "url" | "quote") => Some(DataType::TextContent),
            (Some(crate::research::TYPE_ID), "sources") => Some(DataType::ResearchSources),
            (Some(crate::calendar::TYPE_ID), "data") => Some(DataType::CalendarRecords),
            (Some(crate::calendar::TYPE_ID), "tasks") => Some(DataType::CalendarTasks),
            (Some(crate::calendar::TYPE_ID), "schedules") => Some(DataType::CalendarSchedules),
            (Some(crate::web_sources::TYPE_ID), "links") => Some(DataType::LinkCollection),
            (Some(crate::web_sources::TYPE_ID), "linkCount") => Some(DataType::TextContent),
            (Some(crate::workflow::DOCUMENTS), "archive") => Some(DataType::FileCollection),
            (Some(kind), "files") if crate::workflow::produces_files(kind) => {
                Some(DataType::FileCollection)
            }
            (Some(crate::workflow::DOCUMENTS), "exportPath") => Some(DataType::ExportPath),
            (Some(kind), "signal") if crate::workflow::known(kind) => Some(DataType::Signal),
            _ => None,
        },
    }
}

pub(crate) fn inline_text<'a>(content: &'a Content, port: &str) -> Result<Option<Cow<'a, str>>> {
    match content {
        Content::Note { text } => Ok(Some(Cow::Borrowed(text))),
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == crate::scheme::TYPE_ID => Ok(Some(Cow::Owned(
            crate::scheme::Document::decode(payload)?.text(),
        ))),
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == crate::checklist::CHECKLIST_TYPE => Ok(Some(Cow::Owned(
            crate::checklist::Checklist::decode(payload)?.text(),
        ))),
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } if type_id == crate::site::TYPE_ID => {
            let site = crate::site::Site::decode(payload)?;
            let value = if port == "url" {
                site.url
                    .or_else(|| site.reference.map(|reference| reference.url))
            } else {
                site.reference.map(|reference| reference.quote)
            };
            Ok(value.map(Cow::Owned))
        }
        _ => Ok(None),
    }
}

fn input(content: &Content, port: &str, data_type: DataType) -> Option<usize> {
    if crate::file_filter::Filter::from_content(content).is_some() {
        return (port == "files"
            && matches!(
                data_type,
                DataType::FileCollection | DataType::ImageCollection
            ))
        .then_some(64);
    }
    if portal_type(content) == Some(POOL) {
        return (port == "assets" && poolable(data_type)).then_some(64);
    }
    if portal_type(content) == Some(JUNCTION) {
        return (port == "in" && junction_type(content) == Some(data_type)).then_some(1);
    }
    if matches!(content, Content::Note { .. })
        && port == "text"
        && matches!(data_type, DataType::TextContent | DataType::LinkCollection)
    {
        return Some(8);
    }
    match (portal_type(content), port, data_type) {
        (Some("forge.development"), "trigger", DataType::Signal) => Some(1),
        (Some("forge.study" | "forge.agent"), "context", DataType::ResearchContext) => Some(1),
        (Some("forge.development"), "sources", kind) | (Some("forge.rag"), "data", kind)
            if !matches!(
                kind,
                DataType::ExportPath | DataType::Signal | DataType::ResearchContext
            ) =>
        {
            Some(4096)
        }
        (Some(crate::dataset::TYPE_ID), "trigger", DataType::Signal) => Some(1),
        (Some(crate::cinema::TYPE_ID), "url", DataType::TextContent) => Some(1),
        (Some(kind), "audio", DataType::FileCollection) if crate::workflow::audio_scope(kind) => {
            Some(1)
        }
        (Some(kind), "media", DataType::FileCollection | DataType::ImageCollection)
            if crate::workflow::scope(kind) =>
        {
            Some(1)
        }
        (Some(kind), "trigger", DataType::Signal) if crate::workflow::accepts_signal(kind) => {
            Some(1)
        }
        (
            Some(crate::workflow::EDITOR),
            "files",
            DataType::FileCollection | DataType::ImageCollection,
        ) => Some(1),
        (Some(crate::workflow::TERMINAL), "files", DataType::FileCollection) => Some(1),
        (Some(crate::workflow::COMPRESSOR), "files", DataType::FileCollection) => Some(64),
        (Some(kind), "files", DataType::FileCollection | DataType::ImageCollection)
            if !matches!(
                kind,
                crate::workflow::COMPRESSOR | crate::workflow::TERMINAL
            ) && crate::workflow::known(kind)
                && !crate::workflow::signal(kind) =>
        {
            Some(64)
        }
        (Some(crate::workflow::SAVER), "exportPath", DataType::ExportPath) => Some(1),
        (
            Some(crate::workflow::DOCUMENTS),
            "files",
            DataType::GraphData | DataType::TextContent,
        ) => Some(64),
        // Preserve links in snapshots saved before Documents consolidated its inputs.
        (Some(crate::workflow::DOCUMENTS), "scheme", DataType::GraphData) => Some(64),
        (Some(crate::workflow::DOCUMENTS), "directory", DataType::FileCollection) => Some(1),
        (Some(crate::checklist::CHECKLIST_TYPE), "tasks", DataType::CalendarTasks) => Some(1),
        (_, "schedule", DataType::CalendarSchedules)
            if crate::workflow::accepts_calendar_schedule(content) =>
        {
            Some(1)
        }
        (
            Some(crate::web_sources::TYPE_ID | crate::web_sources::INSPECTION),
            "links",
            DataType::TextContent | DataType::LinkCollection,
        ) => Some(64),
        (Some(GALLERY), "files", DataType::FileCollection | DataType::ImageCollection) => Some(64),
        (
            Some(crate::editor::TYPE_ID),
            crate::editor::INPUT_PORT,
            DataType::ImageCollection | DataType::FileCollection,
        ) => Some(1),
        (
            Some(crate::editor::TYPE_ID),
            "mediaA" | "mediaB",
            DataType::FileCollection | DataType::ImageCollection,
        ) => Some(1),
        (Some(PALETTE), "images", DataType::ImageCollection | DataType::FileCollection)
        | (Some(METADATA), "files", DataType::FileCollection | DataType::ImageCollection) => {
            Some(1)
        }
        (
            Some(COMPARISON),
            "sources",
            DataType::FileCollection | DataType::ImageCollection | DataType::TextContent,
        ) => Some(64),
        (
            Some(crate::research::TYPE_ID),
            "sources",
            DataType::FileCollection | DataType::ImageCollection | DataType::TextContent,
        ) => Some(64),
        (
            Some(crate::intelligent::TYPE_ID),
            "context",
            DataType::ColorPalette
            | DataType::ResearchSources
            | DataType::TabularData
            | DataType::GraphData
            | DataType::TextContent,
        ) => Some(32),
        (
            Some(crate::dataset::TYPE_ID),
            "data",
            DataType::FileCollection
            | DataType::TableSource
            | DataType::TabularData
            | DataType::ColorPalette
            | DataType::ChecklistCompletionRecords
            | DataType::MetadataCollection
            | DataType::CalendarRecords,
        ) => Some(16),
        _ => None,
    }
}

pub(crate) fn is_gallery_input(content: &Content, port: &str) -> bool {
    portal_type(content) == Some(GALLERY) && port == "files"
}

fn gallery_source(content: &Content, port: &str) -> bool {
    crate::reference_monitor::output(content, port)
        || match content {
            Content::Asset { asset } => is_gallery_media(asset.format),
            _ => matches!(
                (portal_type(content), port),
                (Some(GALLERY), "images")
                    | (Some(crate::directory::DIRECTORY_TYPE), "files")
                    | (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT)
            ),
        }
}

fn audio_scope_format(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Wav
            | AssetFormat::Mp3
            | AssetFormat::Flac
            | AssetFormat::Aac
            | AssetFormat::M4a
    ) || crate::video::is_video(format)
}

pub(crate) fn comparison_format(format: AssetFormat) -> bool {
    is_gallery_media(format)
}

pub(crate) fn comparison_source(content: &Content, port: &str) -> bool {
    crate::reference_monitor::output(content, port)
        || match content {
            Content::Asset { asset } => {
                matches!(port, "files" | "images") && comparison_format(asset.format)
            }
            Content::Portal { type_id, .. } if type_id == POOL => port == "out",
            _ if crate::file_filter::Filter::from_content(content).is_some() => {
                output(content, port).is_some()
            }
            _ => matches!(
                (portal_type(content), port),
                (Some(GALLERY), "images" | "files")
                    | (Some(crate::workflow::EDITOR), "files")
                    | (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT)
            ),
        }
}

fn opaque(content: &Content) -> bool {
    matches!(content, Content::Portal { .. })
        && !portal_type(content).is_some_and(|kind| {
            crate::file_filter::Filter::from_type(kind).is_some()
                || crate::workflow::known(kind)
                || crate::workflow::scope(kind)
                || crate::workflow::audio_scope(kind)
        })
        && !matches!(
            portal_type(content),
            Some(
                JUNCTION
                    | POOL
                    | GALLERY
                    | PALETTE
                    | METADATA
                    | COMPARISON
                    | "forge.directory"
                    | "forge.checklist"
                    | crate::dataset::TYPE_ID
                    | crate::scheme::TYPE_ID
                    | crate::site::TYPE_ID
                    | "forge.development"
                    | "forge.rag"
                    | "forge.study"
                    | "forge.agent"
                    | "forge.project-settings"
                    | crate::research::TYPE_ID
                    | crate::intelligent::TYPE_ID
                    | crate::editor::TYPE_ID
                    | crate::calendar::TYPE_ID
                    | crate::web_sources::INSPECTION
                    | crate::web_sources::TYPE_ID
                    | crate::workflow::INDICATOR
                    | crate::reference_monitor::TYPE_ID
            )
        )
}

pub(crate) fn validate_links(nodes: &[Node], links: &[DataLink]) -> Result<()> {
    if links.len() > MAX_LINKS {
        return Err(Error::Limit);
    }
    if links.is_empty() {
        return Ok(());
    }
    let known: HashMap<_, _> = nodes.iter().map(|node| (node.id, &node.content)).collect();
    let mut ids = HashSet::new();
    let mut pairs = HashSet::new();
    let mut counts = HashMap::new();
    let mut indegree = HashMap::<Uuid, usize>::new();
    let mut targets = HashMap::<Uuid, Vec<Uuid>>::new();
    for link in links {
        if link.id.is_nil() || !ids.insert(link.id) || !pairs.insert((&link.source, &link.target)) {
            return Err(Error::Link("LINK_DUPLICATE", "This link already exists"));
        }
        if link.source.node_id == link.target.node_id {
            return Err(Error::Link("LINK_CYCLE", "An object cannot link to itself"));
        }
        let (Some(source), Some(target)) = (
            known.get(&link.source.node_id),
            known.get(&link.target.node_id),
        ) else {
            return Err(Error::Link(
                "LINK_ENDPOINT",
                "Both endpoints must be objects in this project",
            ));
        };
        if link.contract_version != 1
            || link.source.port_id.is_empty()
            || link.target.port_id.is_empty()
            || link.source.port_id.len() > 96
            || link.target.port_id.len() > 96
        {
            return Err(Error::Link("LINK_CONTRACT", "Invalid link contract"));
        }
        if !opaque(source) && !provides(source, &link.source.port_id, link.data_type) {
            return Err(Error::Link(
                "LINK_INCOMPATIBLE",
                "The source does not provide that data type",
            ));
        }
        if portal_type(source) == Some(POOL) && link.source.port_id == "out" {
            check_endpoints(source, &link.source.port_id, target, &link.target.port_id)?;
        }
        if is_gallery_input(target, &link.target.port_id)
            && !opaque(source)
            && !matches!(portal_type(source), Some(JUNCTION | POOL))
            && !gallery_source(source, &link.source.port_id)
        {
            return Err(Error::Link(
                "LINK_INCOMPATIBLE",
                "Choose supported media for Gallery",
            ));
        }
        let count = counts.entry(&link.target).or_insert(0);
        *count += 1;
        if !opaque(target) {
            let visual_junction = link.target.port_id == "in"
                && junction_type(target) == Some(DataType::ImageCollection)
                && link.data_type == DataType::FileCollection
                && matches!(source, Content::Asset { asset } if crate::video::is_video(asset.format));
            // An older snapshot may still contain an image wire to Compressor.
            let legacy_compressor_wire = portal_type(target) == Some(crate::workflow::COMPRESSOR)
                && link.target.port_id == "files"
                && link.data_type == DataType::ImageCollection;
            let limit = input(target, &link.target.port_id, link.data_type)
                .or(legacy_compressor_wire.then_some(64))
                .or(visual_junction.then_some(1))
                .ok_or(Error::Link(
                    "LINK_INCOMPATIBLE",
                    "The target port does not accept this data type",
                ))?;
            if *count > limit {
                return Err(Error::Link(
                    "LINK_CARDINALITY",
                    "The target port has no free inputs",
                ));
            }
        }
        // Table inputs copy snapshots on connection or explicit result save.
        if link.data_type == DataType::TableSource
            && !matches!(portal_type(target), Some(JUNCTION | POOL))
        {
            continue;
        }
        indegree.entry(link.source.node_id).or_default();
        *indegree.entry(link.target.node_id).or_default() += 1;
        targets
            .entry(link.source.node_id)
            .or_default()
            .push(link.target.node_id);
    }
    let mut ready: VecDeque<_> = indegree
        .iter()
        .filter_map(|(id, count)| (*count == 0).then_some(*id))
        .collect();
    let mut visited = 0;
    while let Some(id) = ready.pop_front() {
        visited += 1;
        for target in targets.get(&id).into_iter().flatten() {
            let count = indegree.get_mut(target).expect("target has a degree");
            *count -= 1;
            if *count == 0 {
                ready.push_back(*target);
            }
        }
    }
    if visited != indegree.len() {
        return Err(Error::Link("LINK_CYCLE", "This link would create a cycle"));
    }
    if let Cow::Owned(resolved) = resolved_links(nodes, links) {
        let mut resolved_pairs = HashSet::new();
        let raw_links: HashMap<_, _> = links.iter().map(|link| (link.id, link)).collect();
        for link in &resolved {
            if !resolved_pairs.insert((&link.source, &link.target)) {
                return Err(Error::Link(
                    "LINK_DUPLICATE",
                    "This source already feeds that input",
                ));
            }
            let raw = raw_links[&link.id];
            if raw.source != link.source {
                let target = known[&link.target.node_id];
                if !opaque(target) && input(target, &link.target.port_id, link.data_type).is_none()
                {
                    return Err(Error::Link(
                        "LINK_INCOMPATIBLE",
                        "The routed file is incompatible with this destination",
                    ));
                }
                check_endpoints(
                    known[&link.source.node_id],
                    &link.source.port_id,
                    known[&link.target.node_id],
                    &link.target.port_id,
                )?;
            }
        }
    }
    Ok(())
}

fn retype_junctions(
    nodes: &mut [Node],
    links: &mut [DataLink],
    root: Uuid,
    data_type: DataType,
) -> Result<()> {
    let junctions: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(JUNCTION) || node.id == root)
        .map(|node| node.id)
        .collect();
    let compressors: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(crate::workflow::COMPRESSOR))
        .map(|node| node.id)
        .collect();
    let mut outgoing = HashMap::<Uuid, Vec<usize>>::new();
    for (index, link) in links.iter().enumerate() {
        if junctions.contains(&link.source.node_id) && link.source.port_id != "count" {
            outgoing.entry(link.source.node_id).or_default().push(index);
        }
    }
    let mut pending = vec![root];
    let mut visited = HashSet::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) {
            continue;
        }
        for &index in outgoing.get(&id).into_iter().flatten() {
            let link = &mut links[index];
            if data_type == DataType::ImageCollection
                && link.data_type != data_type
                && link.target.port_id == "files"
                && compressors.contains(&link.target.node_id)
            {
                return Err(Error::Link(
                    "LINK_INCOMPATIBLE",
                    "Compressor accepts file collections",
                ));
            }
            link.data_type = data_type;
            if junctions.contains(&link.target.node_id) {
                pending.push(link.target.node_id);
            }
        }
    }
    let payload = serde_json::to_string(&data_type)?;
    for node in nodes {
        if visited.contains(&node.id)
            && let Content::Portal { payload: saved, .. } = &mut node.content
        {
            *saved = payload.clone();
        }
    }
    Ok(())
}

pub(crate) fn connect(
    nodes: &mut [Node],
    links: &mut Vec<DataLink>,
    id: Uuid,
    mut source: LinkPort,
    target: LinkPort,
) -> Result<()> {
    if source.node_id == target.node_id {
        return Err(Error::Link("LINK_CYCLE", "An object cannot link to itself"));
    }
    let find = |port: &LinkPort| {
        nodes
            .iter()
            .find(|node| node.id == port.node_id)
            .map(|node| &node.content)
            .ok_or(Error::Link("LINK_ENDPOINT", "Link endpoint is missing"))
    };
    let provider = find(&source)?;
    let recipient = find(&target)?;
    if (source.port_id == "signal"
        && portal_type(provider) == Some(crate::workflow::EDITOR)
        && !editor_video_input(nodes, links, source.node_id))
        || (target.port_id == "trigger"
            && portal_type(recipient) == Some(crate::workflow::EDITOR)
            && !editor_video_input(nodes, links, target.node_id))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect a video before wiring Editor signals",
        ));
    }
    if source.port_id == "file" && matches!(provider, Content::Asset { .. }) {
        let preferred = match (portal_type(recipient), target.port_id.as_str()) {
            (Some(PALETTE | crate::editor::TYPE_ID), _) => ["images", "files", "text", "data"],
            (Some(JUNCTION), "in") => ["images", "text", "data", "files"],
            (Some(POOL), "assets") => ["files", "images", "text", "data"],
            _ => ["files", "images", "text", "data"],
        };
        let options = preferred
            .into_iter()
            .filter_map(|port| output(provider, port).map(|kind| (port, kind)));
        let selected = if portal_type(recipient) == Some(JUNCTION) {
            options
                .clone()
                .find(|(_, kind)| Some(*kind) == junction_type(recipient))
                .or_else(|| options.into_iter().next())
        } else if portal_type(recipient) == Some(POOL) {
            options.into_iter().next()
        } else {
            options.into_iter().find(|(port, kind)| {
                input(recipient, &target.port_id, *kind).is_some()
                    && check_endpoints(provider, port, recipient, &target.port_id).is_ok()
            })
        };
        source.port_id = selected
            .ok_or(Error::Link(
                "LINK_INCOMPATIBLE",
                "The file cannot feed this input",
            ))?
            .0
            .into();
    }
    if portal_type(provider) != Some(JUNCTION) {
        check_endpoints(provider, &source.port_id, recipient, &target.port_id)?;
    }
    let data_type = (if is_pool_output(provider, &source.port_id) {
        pool_output_type(nodes, links, source.node_id, recipient, &target.port_id)
    } else {
        output(provider, &source.port_id)
    })
    .ok_or(Error::Link("LINK_INCOMPATIBLE", "Unknown source port"))?;
    let junction_input = portal_type(recipient) == Some(JUNCTION) && target.port_id == "in";
    let pool_input = portal_type(recipient) == Some(POOL) && target.port_id == "assets";
    let documentary_input =
        portal_type(recipient) == Some(crate::workflow::DOCUMENTS) && target.port_id == "files";
    let pool_source = is_pool_output(provider, &source.port_id);
    let previous_urls =
        (junction_input || pool_input || pool_source).then(|| documentary_urls(nodes, links));
    // An ImageCollection junction can temporarily carry a video. Keep the
    // advertised visual route but deliver the video's actual file type.
    let visual_junction = junction_type(recipient) == Some(DataType::ImageCollection)
        && data_type == DataType::FileCollection
        && matches!(provider, Content::Asset { asset } if crate::video::is_video(asset.format));
    let retype =
        (junction_input && !visual_junction && junction_type(recipient) != Some(data_type))
            .then_some(data_type);
    let junction_id = target.node_id;
    let editor_format = match provider {
        Content::Asset { asset }
            if target.port_id == "files"
                && portal_type(recipient) == Some(crate::workflow::EDITOR) =>
        {
            Some(asset.format)
        }
        _ => None,
    };
    let capacity = if junction_input {
        1
    } else {
        input(recipient, &target.port_id, data_type).ok_or(Error::Link(
            "LINK_INCOMPATIBLE",
            "The target port does not accept this data type",
        ))?
    };
    let connection = DataLink {
        id,
        source,
        target,
        data_type,
        contract_version: 1,
        access: AccessMode::ReadOnly,
    };
    if capacity == 1
        && let Some(previous) = links
            .iter_mut()
            .find(|link| link.target == connection.target)
    {
        if previous.id == id || previous.source == connection.source {
            return Err(Error::Link("LINK_DUPLICATE", "This link already exists"));
        }
        *previous = connection;
    } else {
        links.push(connection);
    }
    if let Some(kind) = retype {
        retype_junctions(nodes, links, junction_id, kind)?;
    }
    if (documentary_input || junction_input || pool_input || pool_source)
        && documentary_urls(nodes, links).iter().any(|link| {
            link.0 == id
                || previous_urls
                    .as_ref()
                    .is_some_and(|previous| !previous.contains(link))
        })
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Documentary Assets does not accept URLs",
        ));
    }
    if let Some(format) = editor_format
        && let Some(editor) = nodes.iter_mut().find(|node| node.id == junction_id)
    {
        crate::workflow::clear_other_editor_preset(&mut editor.content, format);
    }
    Ok(())
}

fn documentary_urls(nodes: &[Node], links: &[DataLink]) -> HashSet<(Uuid, Uuid)> {
    let documentary: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(crate::workflow::DOCUMENTS))
        .map(|node| node.id)
        .collect();
    let pools: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(POOL))
        .map(|node| node.id)
        .collect();
    let resolved = resolved_links(nodes, links);
    let mut blocked = HashSet::new();
    for link in resolved.iter().filter(|link| {
        link.data_type == DataType::TextContent
            && link.target.port_id == "files"
            && documentary.contains(&link.target.node_id)
    }) {
        let mut pending = vec![&link.source];
        let mut visited = HashSet::new();
        while let Some(port) = pending.pop() {
            if port.port_id == "url" {
                blocked.insert((link.id, port.node_id));
            } else if port.port_id == "out"
                && pools.contains(&port.node_id)
                && visited.insert(port.node_id)
            {
                pending.extend(
                    resolved
                        .iter()
                        .filter(|wire| {
                            wire.target.node_id == port.node_id && wire.target.port_id == "assets"
                        })
                        .map(|wire| &wire.source),
                );
            }
        }
    }
    blocked
}

fn check_endpoints(
    provider: &Content,
    source_port: &str,
    recipient: &Content,
    target_port: &str,
) -> Result<()> {
    if portal_type(recipient) == Some(crate::workflow::TERMINAL)
        && target_port == "files"
        && !matches!(provider, Content::Asset { asset } if asset.format == AssetFormat::Py)
        && !(portal_type(provider) == Some(crate::workflow::EDITOR) && source_port == "files")
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect a Python file or Editor’s Files output",
        ));
    }
    if portal_type(recipient) == Some(crate::workflow::EDITOR)
        && target_port == "files"
        && !matches!(provider, Content::Asset { asset } if crate::workflow::editor_format(asset.format))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect one file in a format supported by Editor",
        ));
    }
    if is_pool_output(provider, source_port) {
        return Ok(());
    }
    if portal_type(recipient) == Some(crate::dataset::TYPE_ID)
        && target_port == "data"
        && crate::file_filter::Filter::from_content(provider).is_none()
        && matches!(
            output(provider, source_port),
            Some(DataType::FileCollection)
        )
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect a table or Pool to Dataset",
        ));
    }
    if portal_type(recipient) == Some(crate::editor::TYPE_ID)
        && matches!(target_port, "mediaA" | "mediaB")
        && !crate::reference_monitor::output(provider, source_port)
        && !matches!(provider, Content::Asset { asset }
            if matches!(source_port, "files" | "images") && (audio_scope_format(asset.format) || is_gallery_media(asset.format)))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect one image, audio or video file to a Pipeline media input",
        ));
    }
    if portal_type(recipient) == Some(crate::editor::TYPE_ID)
        && target_port == crate::editor::INPUT_PORT
        && !crate::reference_monitor::output(provider, source_port)
        && !match provider {
            Content::Asset { asset } => {
                matches!(source_port, "images" | "files")
                    && crate::editor::accepts_format(asset.format)
            }
            _ if portal_type(provider) == Some(GALLERY) => source_port == "images",
            _ => {
                portal_type(provider) == Some(crate::editor::TYPE_ID)
                    && source_port == crate::editor::OUTPUT_PORT
            }
        }
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Pipeline accepts JPG, PNG, RAW or OpenEXR",
        ));
    }
    if matches!(
        portal_type(recipient),
        Some(crate::web_sources::TYPE_ID | crate::web_sources::INSPECTION)
    ) && (source_port == "linkCount"
        || (portal_type(provider) == Some(crate::site::TYPE_ID) && source_port != "url")
        || !matches!(
            portal_type(provider),
            Some(crate::site::TYPE_ID | crate::web_sources::TYPE_ID | POOL)
        ))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Sources accepts Site links or another Sources object",
        ));
    }
    if portal_type(recipient) == Some(crate::workflow::DOCUMENTS)
        && matches!(target_port, "directory" | "scheme")
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect resources to the Documentary Assets input",
        ));
    }
    if portal_type(recipient) == Some(PALETTE)
        && target_port == "images"
        && !crate::reference_monitor::output(provider, source_port)
        && !match provider {
            Content::Asset { asset } => {
                (source_port == "images" && is_image(asset.format))
                    || (source_port == "files" && crate::video::is_video(asset.format))
            }
            _ if crate::file_filter::Filter::from_content(provider).is_some() => {
                output(provider, source_port).is_some()
            }
            _ => matches!(
                (portal_type(provider), source_port),
                (Some(GALLERY), "images")
                    | (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT)
            ),
        }
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect an image, video file, or Gallery to Palette",
        ));
    }
    if target_port == "audio"
        && portal_type(recipient).is_some_and(crate::workflow::audio_scope)
        && !matches!(provider, Content::Asset { asset } if audio_scope_format(asset.format))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect one audio or video file",
        ));
    }
    if target_port == "media"
        && portal_type(recipient).is_some_and(crate::workflow::scope)
        && !crate::reference_monitor::output(provider, source_port)
        && !(portal_type(provider) == Some(crate::workflow::EDITOR) && source_port == "files")
        && !matches!(provider, Content::Asset { asset }
            if is_image(asset.format) || crate::video::is_video(asset.format))
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect one image or video file",
        ));
    }
    if portal_type(recipient) == Some(COMPARISON)
        && target_port == "sources"
        && !comparison_source(provider, source_port)
    {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Connect visual files or the output of Editor, Gallery, or Pool to Comparison",
        ));
    }
    if portal_type(provider) == Some(COMPARISON) {
        return Err(Error::Link("LINK_INCOMPATIBLE", "Comparison has no output"));
    }
    if is_gallery_input(recipient, target_port) && !gallery_source(provider, source_port) {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Choose supported media for Gallery",
        ));
    }
    if portal_type(provider) == Some(GALLERY) && source_port == "files" {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Choose an active Gallery output",
        ));
    }
    if portal_type(provider) == Some(crate::scheme::TYPE_ID) && source_port == "text" {
        return Err(Error::Link(
            "LINK_INCOMPATIBLE",
            "Use the Schematic Data output",
        ));
    }
    Ok(())
}

pub(crate) fn readable_link(source: &Node, target: &Node, link: &DataLink) -> bool {
    provides(&source.content, &link.source.port_id, link.data_type)
        && input(&target.content, &link.target.port_id, link.data_type).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Position, Space, workflow};

    #[test]
    fn workflow_signal_inputs_replace_one_wire_and_restore_older_graphs() {
        let kinds = [
            "forge.signal-button",
            "forge.signal-timer",
            workflow::DOCUMENTS,
            workflow::SAVER,
            workflow::COMPRESSOR,
            workflow::CONVERTER,
            workflow::LAYOUT,
            workflow::INDICATOR,
        ];
        let nodes: Vec<_> = kinds
            .into_iter()
            .map(|kind| Node {
                id: Uuid::new_v4(),
                label: kind.into(),
                position: Position { x: 0.0, y: 0.0 },
                size: None,
                color: None,
                content: Content::Portal {
                    plain_id: Uuid::new_v4(),
                    type_id: kind.into(),
                    schema_version: 1,
                    payload: "{}".into(),
                },
            })
            .collect();
        let mut space = Space {
            project_id: Uuid::new_v4(),
            title: "Signal ports".into(),
            nodes,
            groups: Vec::new(),
            links: Vec::new(),
        };
        let button = space.nodes[0].id;
        let timer = space.nodes[1].id;
        let targets: Vec<_> = space.nodes[2..].iter().map(|node| node.id).collect();
        let connect_signal = |space: &mut Space, source, target| {
            connect(
                &mut space.nodes,
                &mut space.links,
                Uuid::new_v4(),
                LinkPort {
                    node_id: source,
                    port_id: "signal".into(),
                },
                LinkPort {
                    node_id: target,
                    port_id: "trigger".into(),
                },
            )
            .unwrap();
        };
        for &target in &targets {
            connect_signal(&mut space, button, target);
        }
        space.validate().unwrap();
        let first = space.links.clone();
        for &target in &targets {
            connect_signal(&mut space, timer, target);
        }
        assert_eq!(space.links.len(), targets.len());
        assert!(space.links.iter().all(|link| link.source.node_id == timer));
        space.validate().unwrap();

        let second = std::mem::replace(&mut space.links, first.clone());
        space.links.extend(second);
        assert_eq!(space.validate().unwrap_err().code(), "LINK_CARDINALITY");
        space.remove_retired_links();
        assert_eq!(space.links, first);
        space.validate().unwrap();
    }

    #[test]
    fn opaque_portals_keep_known_link_shapes_but_cannot_form_cycles() {
        let nodes: Vec<_> = (0..3)
            .map(|_| Node {
                id: Uuid::new_v4(),
                label: "Unknown Plain".into(),
                position: Position { x: 0.0, y: 0.0 },
                size: None,
                color: None,
                content: Content::Portal {
                    plain_id: Uuid::new_v4(),
                    type_id: "forge.external".into(),
                    schema_version: 2,
                    payload: "{}".into(),
                },
            })
            .collect();
        let link = |from: usize, to: usize| DataLink {
            id: Uuid::new_v4(),
            source: LinkPort {
                node_id: nodes[from].id,
                port_id: "output".into(),
            },
            target: LinkPort {
                node_id: nodes[to].id,
                port_id: "input".into(),
            },
            data_type: DataType::TextContent,
            contract_version: 1,
            access: AccessMode::ReadOnly,
        };
        let first = link(0, 1);
        let second = link(1, 2);
        validate_links(&nodes, &[first.clone(), second.clone()]).unwrap();
        assert!(!readable_link(&nodes[0], &nodes[1], &first));
        assert_eq!(
            validate_links(&nodes, &[first, second, link(2, 0)])
                .unwrap_err()
                .code(),
            "LINK_CYCLE"
        );
    }
}
