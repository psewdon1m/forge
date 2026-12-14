use std::{borrow::Cow, collections::HashMap};

use super::*;
use crate::directory::DirectoryFile;

fn generated_assets(project: &Project, type_id: &str, target: Uuid) -> Vec<AssetRef> {
    match type_id {
        crate::dataset::TYPE_ID => project.dataset_csv_assets(target),
        crate::workflow::CONTENT_REDACTION => project.redaction_assets(target),
        crate::workflow::SEMANTIC_DEIDENTIFICATION => project.semantic_assets(target),
        _ => project.cleaner_assets(target),
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum SourceFile {
    Managed(AssetRef),
    Directory(DirectoryFile),
}

impl SourceFile {
    pub fn version_id(&self) -> Uuid {
        match self {
            Self::Managed(asset) => asset.version_id,
            Self::Directory(file) => file.version_id,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::Managed(asset) => &asset.name,
            Self::Directory(file) => &file.name,
        }
    }

    pub(super) fn bytes(&self) -> u64 {
        match self {
            Self::Managed(asset) => asset.bytes,
            Self::Directory(file) => file.bytes,
        }
    }

    pub(super) fn format(&self) -> Option<AssetFormat> {
        match self {
            Self::Managed(asset) => Some(asset.format),
            Self::Directory(file) => file.format,
        }
    }

    pub(super) fn same_version(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Managed(a), Self::Managed(b)) => a == b,
            (Self::Directory(a), Self::Directory(b)) => {
                a.relative_path == b.relative_path
                    && a.asset_id == b.asset_id
                    && a.version_id == b.version_id
                    && a.fingerprint == b.fingerprint
                    && a.bytes == b.bytes
                    && a.format == b.format
            }
            _ => false,
        }
    }

    pub(super) fn open_for_inspection(
        &self,
        project: &Project,
    ) -> Result<(Option<String>, cap_std::fs::File)> {
        match self {
            Self::Managed(asset) => {
                if let Some(file) = project.open_generated_asset(asset)? {
                    if file.metadata()?.len() != asset.bytes {
                        return Err(Error::AssetIntegrity);
                    }
                    return Ok((None, cap_std::fs::File::from_std(file)));
                }
                let (path, file) = AssetStore::open(&project.root, &project.connection, false)?
                    .inspection(asset)?;
                Ok((Some(path), file))
            }
            Self::Directory(file) => Ok((
                Some(file.relative_path.join("/")),
                cap_std::fs::File::from_std(directory::inspection_file(&project.root, file)?),
            )),
        }
    }

    pub(super) fn verify(
        &mut self,
        project: &Project,
        output: &mut impl Write,
        limit: u64,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        match self {
            Self::Managed(asset) => {
                if project.verify_generated_asset(asset, output, limit, &mut checkpoint)? {
                    return Ok(());
                }
                if asset.bytes > limit {
                    return Err(Error::Limit);
                }
                let store = AssetStore::open(&project.root, &project.connection, false)
                    .map_err(|_| Error::AssetIntegrity)?;
                store.copy_verified_with_checkpoint(asset, output, checkpoint)
            }
            Self::Directory(file) => {
                file.sha256 = Some(directory::read_file(
                    &project.root,
                    file,
                    limit,
                    output,
                    checkpoint,
                )?);
                Ok(())
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFilePage {
    pub source_revision: String,
    pub total: usize,
    pub next_offset: Option<usize>,
    pub items: Vec<SourceFile>,
    #[serde(skip_serializing_if = "is_zero")]
    pub unavailable_count: usize,
}

pub(super) fn is_zero(value: &usize) -> bool {
    *value == 0
}

pub(super) fn pool_sources<'a, 'b>(
    space: &'a Space,
    links: &'b [DataLink],
    root: Uuid,
) -> Result<Vec<(&'a Node, &'b DataLink)>> {
    let nodes: HashMap<_, _> = space.nodes.iter().map(|node| (node.id, node)).collect();
    let mut inputs: HashMap<Uuid, Vec<&DataLink>> = HashMap::new();
    for link in links.iter().filter(|link| link.target.port_id == "assets") {
        inputs.entry(link.target.node_id).or_default().push(link);
    }
    let mut pending = vec![root];
    let mut visited = std::collections::HashSet::new();
    let mut origins = Vec::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) {
            continue;
        }
        for &link in inputs.get(&id).into_iter().flatten() {
            let Some(node) = nodes.get(&link.source.node_id) else {
                continue;
            };
            if matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
                && link.source.port_id == "out"
            {
                pending.push(node.id);
            } else {
                if origins.len() >= 5_000 {
                    return Err(Error::Limit);
                }
                origins.push((*node, link));
            }
        }
    }
    Ok(origins)
}

pub(super) fn linked_text<'a>(
    db: &Connection,
    root: &Dir,
    space: &'a Space,
    node: &'a Node,
    port: &str,
) -> Result<Option<SourceText<'a>>> {
    if matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL) {
        if port == "out" {
            return note_output(db, root, space, node, port).map(Some);
        }
        if matches!(port, "count" | "totalSize") {
            let value = pool_file_metric(db, root, space, node.id, port, &mut 50_000)?;
            return Ok(Some(SourceText {
                text: Cow::Owned(value),
                includes_site_quote: false,
            }));
        }
    }
    if let Content::Note { .. } = &node.content
        && space
            .links
            .iter()
            .any(|link| link.target.node_id == node.id)
    {
        return note_output(db, root, space, node, port).map(Some);
    }
    if is_link_count(&node.content, port) {
        return Ok(Some(SourceText {
            text: Cow::Owned(crate::web_sources::count(space, node.id)?.to_string()),
            includes_site_quote: false,
        }));
    }
    Ok(
        direct_text(db, root, &node.content, port)?.map(|text| SourceText {
            text,
            includes_site_quote: port == "quote",
        }),
    )
}

pub(super) struct SourceText<'a> {
    pub(super) text: Cow<'a, str>,
    pub(super) includes_site_quote: bool,
}

fn is_link_count(content: &Content, port: &str) -> bool {
    port == "linkCount"
        && matches!(content, Content::Portal { type_id, .. } if type_id == crate::web_sources::TYPE_ID)
}

pub(super) fn size_metric_text(port: &str, value: &str) -> Option<String> {
    let label = match port {
        "folderSize" => "Folder size",
        "totalSize" => "Total size",
        _ => return None,
    };
    let bytes = value.parse().ok()?;
    Some(format!("{label} {}", crate::byte_size::format_bytes(bytes)))
}

pub(super) fn link_collection_text(space: &Space, source: Uuid) -> Result<String> {
    let mut text = String::new();
    for url in crate::web_sources::urls(space, source)? {
        append_text(&mut text, "", &url)?;
    }
    Ok(text)
}

fn note_output<'a>(
    db: &Connection,
    root: &Dir,
    space: &'a Space,
    note: &'a Node,
    port: &str,
) -> Result<SourceText<'a>> {
    let nodes: HashMap<_, _> = space.nodes.iter().map(|node| (node.id, node)).collect();
    let mut inputs: HashMap<_, Vec<_>> = HashMap::new();
    for link in &space.links {
        if let (Some(&source), Some(&target)) = (
            nodes.get(&link.source.node_id),
            nodes.get(&link.target.node_id),
        ) && (matches!(target.content, Content::Note { .. })
            || matches!(&target.content, Content::Portal { type_id, .. } if type_id == data_links::POOL))
            && readable_link(source, target, link)
        {
            let port = link.source.port_id.as_str();
            let input = match (link.target.port_id.as_str(), link.data_type) {
                ("text", DataType::TextContent | DataType::LinkCollection)
                | ("assets", DataType::TextContent | DataType::LinkCollection) => {
                    (port, link.data_type)
                }
                ("assets", DataType::FileCollection) => match &source.content {
                    Content::Asset { asset }
                        if matches!(asset.format, AssetFormat::Txt | AssetFormat::Md) =>
                    {
                        ("text", DataType::TextContent)
                    }
                    Content::Portal { type_id, .. }
                        if type_id == data_links::POOL && port == "out" =>
                    {
                        (port, DataType::TextContent)
                    }
                    _ => continue,
                },
                _ => continue,
            };
            inputs
                .entry(target.id)
                .or_default()
                .push((source, input.0, input.1));
        }
    }

    let mut stack = vec![(note, port, DataType::TextContent)];
    let mut text = String::new();
    let mut includes_site_quote = false;
    let mut leaves = HashMap::new();
    // The saved graph is acyclic. Visit in input order without recursion, with a work
    // budget for shared subgraphs that can be expanded more than once.
    let mut remaining = 50_000;
    while let Some((node, port, data_type)) = stack.pop() {
        if remaining == 0 {
            return Err(Error::Limit);
        }
        remaining -= 1;

        if let Content::Note { text: own_text } = &node.content {
            append_text(&mut text, "", own_text)?;
            if let Some(links) = inputs.get(&node.id) {
                stack.extend(links.iter().rev().copied());
            }
            continue;
        }
        if port == "out"
            && data_type == DataType::TextContent
            && matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
        {
            if let Some(links) = inputs.get(&node.id) {
                stack.extend(links.iter().rev().copied());
            }
            continue;
        }

        use std::collections::hash_map::Entry;
        let value = match leaves.entry((node.id, port)) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) if data_type == DataType::LinkCollection => {
                entry.insert(Some(Cow::Owned(link_collection_text(space, node.id)?)))
            }
            Entry::Vacant(entry) if is_link_count(&node.content, port) => entry.insert(Some(
                Cow::Owned(crate::web_sources::count(space, node.id)?.to_string()),
            )),
            Entry::Vacant(entry)
                if matches!(port, "count" | "totalSize")
                    && matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL) =>
            {
                entry.insert(Some(Cow::Owned(pool_file_metric(
                    db,
                    root,
                    space,
                    node.id,
                    port,
                    &mut remaining,
                )?)))
            }
            Entry::Vacant(entry) => entry.insert(direct_text(db, root, &node.content, port)?),
        };
        if let Some(value) = value {
            if let Some(display) = size_metric_text(port, value) {
                append_text(&mut text, "", &display)?;
            } else {
                let label = match port {
                    "fileCount" => "File count ",
                    "imageCount" => "Image count ",
                    "linkCount" => "Link count ",
                    _ => "",
                };
                append_text(&mut text, label, value)?;
            }
            includes_site_quote |= port == "quote";
        }
    }
    Ok(SourceText {
        text: Cow::Owned(text),
        includes_site_quote,
    })
}

fn append_text(output: &mut String, prefix: &str, text: &str) -> Result<()> {
    if text.is_empty() {
        return Ok(());
    }
    let separate = !output.is_empty() && !output.ends_with('\n');
    if output.len() + usize::from(separate) + prefix.len() + text.len()
        > crate::model::MAX_NOTE_BYTES
    {
        return Err(Error::Limit);
    }
    if separate {
        output.push('\n');
    }
    output.push_str(prefix);
    output.push_str(text);
    Ok(())
}

fn direct_text<'a>(
    db: &Connection,
    root: &Dir,
    content: &'a Content,
    port: &str,
) -> Result<Option<Cow<'a, str>>> {
    if let Content::Asset { asset } = content {
        validate_asset_ref(&mut db.prepare(ASSET_METADATA_QUERY)?, asset)?;
        let text = AssetStore::open(root, db, false)?.read_text(asset)?;
        return Ok(Some(Cow::Owned(text)));
    }
    if matches!(port, "fileCount" | "folderSize") {
        let directory = directory::Directory::from_content(content)?;
        let (count, bytes) = directory::statistics(root, &directory)?;
        let value = if port == "fileCount" { count } else { bytes };
        return Ok(Some(Cow::Owned(value.to_string())));
    }
    if let (
        "imageCount" | "totalSize",
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        },
    ) = (port, content)
        && type_id == GALLERY
    {
        let mut query = db.prepare(ASSET_METADATA_QUERY)?;
        let mut value = 0;
        for item in Gallery::decode(payload)?.items {
            let asset = gallery_asset(&mut query, &item)?;
            value += if port == "totalSize" {
                asset.bytes
            } else {
                u64::from(is_image(asset.format))
            };
        }
        return Ok(Some(Cow::Owned(value.to_string())));
    }
    data_links::inline_text(content, port)
}

#[derive(Clone)]
pub(super) struct FolderStamp {
    id: Uuid,
    revision: String,
    unavailable_count: usize,
}

impl FolderStamp {
    pub(super) fn new(id: Uuid, files: &directory::FileCollection) -> Self {
        Self {
            id,
            revision: files.revision.clone(),
            unavailable_count: files.unavailable_count,
        }
    }
}

pub(super) enum LinkedCollection<'a> {
    Managed(ManagedCollection<'a>),
    Editor(Option<AssetRef>),
    Generated(Vec<AssetRef>),
    Directory(Uuid, directory::FileCollection),
    Live {
        files: Vec<SourceFile>,
        folders: Vec<FolderStamp>,
        revision: String,
    },
}

fn pool_folders(
    root: &Dir,
    space: &Space,
    links: &[DataLink],
    node_id: Uuid,
) -> Result<Vec<(Uuid, directory::FileCollection)>> {
    let mut seen = std::collections::HashSet::new();
    let mut folders = Vec::new();
    for (source, link) in pool_sources(space, links, node_id)? {
        if link.data_type == DataType::FileCollection
            && matches!(&source.content, Content::Portal { type_id, .. } if type_id == DIRECTORY_TYPE)
            && seen.insert(source.id)
        {
            let directory = directory::Directory::from_content(&source.content)?;
            folders.push((source.id, directory::file_collection(root, &directory)?));
        }
    }
    Ok(folders)
}

fn pool_file_metric(
    db: &Connection,
    root: &Dir,
    space: &Space,
    node_id: Uuid,
    port: &str,
    budget: &mut usize,
) -> Result<String> {
    let collection = LinkedCollection::pool_with_budget(db, root, space, node_id, budget)?;
    if port == "count" {
        return Ok(collection.len().to_string());
    }
    let bytes = collection
        .files(db, 0..collection.len())?
        .iter()
        .try_fold(0u64, |sum, file| {
            sum.checked_add(file.bytes()).ok_or(Error::Limit)
        })?;
    Ok(bytes.to_string())
}

impl<'a> LinkedCollection<'a> {
    pub(super) fn live(files: Vec<SourceFile>, mut folders: Vec<FolderStamp>) -> Result<Self> {
        folders.sort_by_key(|folder| folder.id);
        folders.dedup_by_key(|folder| folder.id);
        let revision = digest(&encode(&files)?);
        Ok(Self::Live {
            files,
            folders,
            revision,
        })
    }

    pub(super) fn pool(project: &Project, space: &'a Space, node_id: Uuid) -> Result<Self> {
        let collection = Self::pool_with_budget(
            &project.connection,
            &project.root,
            space,
            node_id,
            &mut 50_000,
        )?;
        let mut additions = Vec::new();
        let mut live_folders = Vec::new();
        let mut reader = file_filters::FilterReader::new(project, space);
        for (source, link) in pool_sources(space, &space.links, node_id)? {
            match &source.content {
                Content::Portal { type_id, .. } if type_id == crate::workflow::EDITOR => {
                    additions.extend(
                        project
                            .live_editor_asset(space, source.id)
                            .map(SourceFile::Managed),
                    );
                }
                Content::Portal { type_id, .. }
                    if type_id == crate::dataset::TYPE_ID
                        || crate::workflow::privacy_producer(type_id) =>
                {
                    additions.extend(
                        generated_assets(project, type_id, source.id)
                            .into_iter()
                            .map(SourceFile::Managed),
                    );
                }
                content if crate::file_filter::Filter::from_content(content).is_some() => {
                    if let Self::Live { files, folders, .. } =
                        reader.output(source, &link.source.port_id)?
                    {
                        additions.extend(files);
                        live_folders.extend(folders);
                    }
                }
                _ => {}
            }
        }
        if additions.is_empty() && live_folders.is_empty() {
            return Ok(collection);
        }
        let mut files = collection.files(&project.connection, 0..collection.len())?;
        let mut seen: std::collections::HashSet<_> =
            files.iter().map(SourceFile::version_id).collect();
        let before = files.len();
        for file in additions {
            if seen.insert(file.version_id()) {
                files.push(file);
            }
        }
        if files.len() == before && live_folders.is_empty() {
            return Ok(collection);
        }
        if files.len() > 5000 {
            return Err(Error::Limit);
        }
        if let Self::Live { folders, .. } = collection {
            live_folders.extend(folders);
        }
        Self::live(files, live_folders)
    }

    fn pool_with_budget(
        db: &Connection,
        root: &Dir,
        space: &'a Space,
        node_id: Uuid,
        budget: &mut usize,
    ) -> Result<Self> {
        let links = data_links::resolved_links(&space.nodes, &space.links);
        let managed = ManagedCollection::pool(db, root, space, &links, node_id, budget)?;
        let folders = pool_folders(root, space, &links, node_id)?;
        if folders.is_empty() {
            return Ok(Self::Managed(managed));
        }
        let mut files: Vec<_> = managed
            .assets(db, 0..managed.len())?
            .into_iter()
            .map(SourceFile::Managed)
            .collect();
        let mut seen: std::collections::HashSet<_> =
            files.iter().map(SourceFile::version_id).collect();
        for (_, entries) in &folders {
            for file in &entries.files {
                if seen.insert(file.version_id) {
                    if files.len() >= 5_000 {
                        return Err(Error::Limit);
                    }
                    files.push(SourceFile::Directory(file.clone()));
                }
            }
        }
        Self::live(
            files,
            folders
                .iter()
                .map(|(id, files)| FolderStamp::new(*id, files))
                .collect(),
        )
    }

    pub(super) fn from_link(
        project: &Project,
        space: &'a Space,
        node: &'a Node,
        link: &'a DataLink,
    ) -> Result<Self> {
        if crate::file_filter::Filter::from_content(&node.content).is_some() {
            return file_filters::FilterReader::new(project, space)
                .output(node, &link.source.port_id);
        }
        if matches!(&node.content, Content::Portal { type_id, .. } if type_id == crate::workflow::EDITOR)
        {
            return Ok(Self::Editor(project.live_editor_asset(space, node.id)));
        }
        if let Content::Portal { type_id, .. } = &node.content
            && (type_id == crate::dataset::TYPE_ID || crate::workflow::privacy_producer(type_id))
        {
            return Ok(Self::Generated(generated_assets(project, type_id, node.id)));
        }
        if matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL) {
            return Self::pool(project, space, node.id);
        }
        if matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == DIRECTORY_TYPE)
            && link.data_type == DataType::FileCollection
        {
            let directory = directory::Directory::from_content(&node.content)?;
            return directory::file_collection(&project.root, &directory)
                .map(|files| Self::Directory(node.id, files));
        }
        ManagedCollection::from_link(&project.connection, &project.root, space, node, link)
            .map(Self::Managed)
    }

    pub(super) fn len(&self) -> usize {
        match self {
            Self::Managed(files) => files.len(),
            Self::Editor(asset) => usize::from(asset.is_some()),
            Self::Generated(files) => files.len(),
            Self::Directory(_, files) => files.files.len(),
            Self::Live { files, .. } => files.len(),
        }
    }

    pub(super) fn revision(&self) -> String {
        match self {
            Self::Managed(files) => files.revision(),
            Self::Editor(asset) => asset
                .as_ref()
                .map(|asset| asset.version_id.to_string())
                .unwrap_or_default(),
            Self::Directory(_, files) => files.revision.clone(),
            Self::Generated(files) => {
                digest(&serde_json::to_vec(files).expect("asset references serialize"))
            }
            Self::Live { revision, .. } => revision.clone(),
        }
    }

    pub(super) fn unavailable_count(&self) -> usize {
        match self {
            Self::Managed(_) | Self::Editor(_) | Self::Generated(_) => 0,
            Self::Directory(_, files) => files.unavailable_count,
            Self::Live { folders, .. } => {
                folders.iter().map(|folder| folder.unavailable_count).sum()
            }
        }
    }

    pub(super) fn files(&self, db: &Connection, range: Range<usize>) -> Result<Vec<SourceFile>> {
        match self {
            Self::Managed(files) => Ok(files
                .assets(db, range)?
                .into_iter()
                .map(SourceFile::Managed)
                .collect()),
            Self::Editor(asset) => Ok(if range.is_empty() {
                vec![]
            } else {
                asset.iter().cloned().map(SourceFile::Managed).collect()
            }),
            Self::Directory(_, files) => Ok(files.files[range]
                .iter()
                .cloned()
                .map(SourceFile::Directory)
                .collect()),
            Self::Generated(files) => Ok(files[range]
                .iter()
                .cloned()
                .map(SourceFile::Managed)
                .collect()),
            Self::Live { files, .. } => Ok(files[range].to_vec()),
        }
    }

    pub(super) fn version(&self, db: &Connection, id: Uuid) -> Result<Option<SourceFile>> {
        match self {
            Self::Managed(files) => Ok(files.version(db, id)?.map(SourceFile::Managed)),
            Self::Editor(asset) => Ok(asset
                .as_ref()
                .filter(|asset| asset.version_id == id)
                .cloned()
                .map(SourceFile::Managed)),
            Self::Directory(_, files) => Ok(files
                .files
                .iter()
                .find(|item| item.version_id == id)
                .cloned()
                .map(SourceFile::Directory)),
            Self::Generated(files) => Ok(files
                .iter()
                .find(|file| file.version_id == id)
                .cloned()
                .map(SourceFile::Managed)),
            Self::Live { files, .. } => {
                Ok(files.iter().find(|file| file.version_id() == id).cloned())
            }
        }
    }

    pub(super) fn verify_revision(&self, project: &Project) -> Result<()> {
        let folders = match self {
            Self::Managed(_) | Self::Editor(_) | Self::Generated(_) => return Ok(()),
            Self::Directory(id, files) => vec![(*id, files.revision.as_str())],
            Self::Live { folders, .. } => folders
                .iter()
                .map(|folder| (folder.id, folder.revision.as_str()))
                .collect(),
        };
        let (space, _, _) = project.read_data_head()?;
        for (node_id, old) in folders {
            let node = space
                .nodes
                .iter()
                .find(|node| node.id == node_id)
                .ok_or(Error::Link(
                    "SOURCE_CHANGED",
                    "The source changed. Refresh to read its current version",
                ))?;
            let directory = directory::Directory::from_content(&node.content)?;
            let live = directory::file_collection(&project.root, &directory)?;
            check_source_revision(&live.revision, Some(old))?;
        }
        Ok(())
    }
}
