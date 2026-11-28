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
const MAX_LINKS: usize = 50_000;
const MAX_ITEMS: usize = 5_000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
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
    CalendarRecords,
    CalendarTasks,
    LinkCollection,
    Signal,
    ExportPath,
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

/// Resolve each connected destination to the original output, retaining the destination wire's ID.
pub(crate) fn resolved_links<'a>(nodes: &[Node], links: &'a [DataLink]) -> Cow<'a, [DataLink]> {
    let junctions: HashSet<_> = nodes
        .iter()
        .filter(|node| portal_type(&node.content) == Some(JUNCTION))
        .map(|node| node.id)
        .collect();
    if junctions.is_empty() {
        return Cow::Borrowed(links);
    }
    let mut branches = HashMap::<Uuid, Vec<Uuid>>::new();
    let mut origins = HashMap::<Uuid, &LinkPort>::new();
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
            origins.insert(target, &link.source);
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
                    link.source = (*origins.get(&link.source.node_id)?).clone();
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
            | AssetFormat::Psd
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
            (Some(GALLERY), "files") => Some(DataType::FileCollection),
            (Some(GALLERY), "imageCount" | "totalSize") => Some(DataType::TextContent),
            (Some(crate::directory::DIRECTORY_TYPE), "files") => Some(DataType::FileCollection),
            (Some(crate::directory::DIRECTORY_TYPE), "path") => Some(DataType::ExportPath),
            (Some(crate::directory::DIRECTORY_TYPE), "fileCount" | "folderSize") => {
                Some(DataType::TextContent)
            }
            (Some(GALLERY), "images") => Some(DataType::ImageCollection),
            (Some(crate::editor::TYPE_ID), "batch") => Some(DataType::FileCollection),
            (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT) => {
                Some(DataType::ImageCollection)
            }
            (Some(PALETTE), "palette") => Some(DataType::ColorPalette),
            (Some(METADATA), "metadata") => Some(DataType::MetadataCollection),
            (Some(COMPARISON), "comparison") => Some(DataType::ComparisonResult),
            (Some(crate::checklist::CHECKLIST_TYPE), "text") => Some(DataType::TextContent),
            (Some(crate::checklist::CHECKLIST_TYPE), "completions") => {
                Some(DataType::ChecklistCompletionRecords)
            }
            (Some(crate::dataset::TYPE_ID), "rows") => Some(DataType::TabularData),
            (Some(crate::intelligent::TYPE_ID), "data") => Some(DataType::TableSource),
            (Some(crate::scheme::TYPE_ID), "graph") => Some(DataType::GraphData),
            (Some(crate::scheme::TYPE_ID), "text") => Some(DataType::TextContent),
            (Some(crate::site::TYPE_ID), "url" | "quote") => Some(DataType::TextContent),
            (Some(crate::research::TYPE_ID), "sources") => Some(DataType::ResearchSources),
            (Some(crate::calendar::TYPE_ID), "data") => Some(DataType::CalendarRecords),
            (Some(crate::calendar::TYPE_ID), "tasks") => Some(DataType::CalendarTasks),
            (Some(crate::calendar::SOURCES), "links") => Some(DataType::LinkCollection),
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
    if portal_type(content) == Some(JUNCTION) {
        return (port == "in" && junction_type(content) == Some(data_type)).then_some(1);
    }
    if matches!(content, Content::Note { .. })
        && port == "text"
        && data_type == DataType::TextContent
    {
        return Some(8);
    }
    match (portal_type(content), port, data_type) {
        (Some(kind), "media", DataType::FileCollection | DataType::ImageCollection)
            if crate::workflow::scope(kind) =>
        {
            Some(1)
        }
        (Some(kind), "trigger", DataType::Signal)
            if crate::workflow::known(kind) && !crate::workflow::signal(kind) =>
        {
            Some(16)
        }
        (
            Some(crate::workflow::EDITOR),
            "files",
            DataType::FileCollection | DataType::ImageCollection,
        ) => Some(1),
        (Some(kind), "files", DataType::FileCollection | DataType::ImageCollection)
            if crate::workflow::known(kind) && !crate::workflow::signal(kind) =>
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
        (
            Some(crate::calendar::SOURCES),
            "links",
            DataType::TextContent | DataType::LinkCollection,
        ) => Some(64),
        (Some(GALLERY), "files", DataType::FileCollection | DataType::ImageCollection) => Some(64),
        (
            Some(crate::editor::TYPE_ID),
            crate::editor::INPUT_PORT,
            DataType::ImageCollection | DataType::FileCollection,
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
            DataType::TableSource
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
    match content {
        Content::Asset { asset } => is_gallery_media(asset.format),
        _ => matches!(
            (portal_type(content), port),
            (Some(GALLERY), "images")
                | (Some(crate::directory::DIRECTORY_TYPE), "files")
                | (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT)
        ),
    }
}

pub(crate) fn comparison_format(format: AssetFormat) -> bool {
    format.is_vector()
        || matches!(
            format,
            AssetFormat::Jpeg
                | AssetFormat::Png
                | AssetFormat::Tiff
                | AssetFormat::Raw
                | AssetFormat::Heic
                | AssetFormat::Psd
                | AssetFormat::Webp
                | AssetFormat::Mp4
                | AssetFormat::Mov
                | AssetFormat::Mkv
        )
}

pub(crate) fn comparison_source(content: &Content, port: &str) -> bool {
    match content {
        Content::Asset { asset } => {
            matches!(port, "files" | "images") && comparison_format(asset.format)
        }
        _ => matches!(
            (portal_type(content), port),
            (Some(GALLERY), "images" | "files")
                | (Some(crate::editor::TYPE_ID), crate::editor::OUTPUT_PORT)
        ),
    }
}

fn opaque(content: &Content) -> bool {
    matches!(content, Content::Portal { .. })
        && !portal_type(content)
            .is_some_and(|kind| crate::workflow::known(kind) || crate::workflow::scope(kind))
        && !matches!(
            portal_type(content),
            Some(
                JUNCTION
                    | GALLERY
                    | PALETTE
                    | METADATA
                    | COMPARISON
                    | "forge.directory"
                    | "forge.checklist"
                    | crate::dataset::TYPE_ID
                    | crate::scheme::TYPE_ID
                    | crate::site::TYPE_ID
                    | crate::research::TYPE_ID
                    | crate::intelligent::TYPE_ID
                    | crate::editor::TYPE_ID
                    | crate::calendar::TYPE_ID
                    | crate::calendar::SOURCES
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
        if !opaque(source) && output(source, &link.source.port_id) != Some(link.data_type) {
            return Err(Error::Link(
                "LINK_INCOMPATIBLE",
                "The source does not provide that data type",
            ));
        }
        if is_gallery_input(target, &link.target.port_id)
            && !opaque(source)
            && portal_type(source) != Some(JUNCTION)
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
            let limit = input(target, &link.target.port_id, link.data_type).ok_or(Error::Link(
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
        if link.data_type == DataType::TableSource && portal_type(target) != Some(JUNCTION) {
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
        let raw_sources: HashMap<_, _> = links.iter().map(|link| (link.id, &link.source)).collect();
        for link in &resolved {
            if !resolved_pairs.insert((&link.source, &link.target)) {
                return Err(Error::Link(
                    "LINK_DUPLICATE",
                    "This source already feeds that input",
                ));
            }
            if raw_sources[&link.id] != &link.source {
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
        .filter(|node| portal_type(&node.content) == Some(JUNCTION))
        .map(|node| node.id)
        .collect();
    let mut outgoing = HashMap::<Uuid, Vec<usize>>::new();
    for (index, link) in links.iter().enumerate() {
        if junctions.contains(&link.source.node_id) {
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
    source: LinkPort,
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
    if portal_type(provider) != Some(JUNCTION) {
        check_endpoints(provider, &source.port_id, recipient, &target.port_id)?;
    }
    let data_type = output(provider, &source.port_id)
        .ok_or(Error::Link("LINK_INCOMPATIBLE", "Unknown source port"))?;
    let junction_input = portal_type(recipient) == Some(JUNCTION) && target.port_id == "in";
    let retype = junction_input && junction_type(recipient) != Some(data_type);
    let junction_id = target.node_id;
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
    if retype {
        retype_junctions(nodes, links, junction_id, data_type)?;
    }
    Ok(())
}

fn check_endpoints(
    provider: &Content,
    source_port: &str,
    recipient: &Content,
    target_port: &str,
) -> Result<()> {
    if portal_type(recipient) == Some(crate::editor::TYPE_ID)
        && target_port == crate::editor::INPUT_PORT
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
    if portal_type(recipient) == Some(crate::calendar::SOURCES)
        && !matches!(
            portal_type(provider),
            Some(crate::site::TYPE_ID | crate::calendar::SOURCES)
        )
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
        && !match provider {
            Content::Asset { asset } => {
                (source_port == "images" && is_image(asset.format))
                    || (source_port == "files" && crate::video::is_video(asset.format))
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
    if target_port == "media"
        && portal_type(recipient).is_some_and(crate::workflow::scope)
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
            "Choose a supported media file or Gallery for Comparison",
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
            "Use the Scheme Data output",
        ));
    }
    Ok(())
}

pub(crate) fn readable_link(source: &Node, target: &Node, link: &DataLink) -> bool {
    output(&source.content, &link.source.port_id) == Some(link.data_type)
        && input(&target.content, &link.target.port_id, link.data_type).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Position;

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
