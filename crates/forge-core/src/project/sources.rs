use std::{borrow::Cow, collections::HashMap};

use super::*;
use crate::directory::DirectoryFile;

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

    pub(super) fn verify(
        &mut self,
        project: &Project,
        output: &mut impl Write,
        limit: u64,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        match self {
            Self::Managed(asset) => {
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

pub(super) fn linked_text<'a>(
    db: &Connection,
    root: &Dir,
    space: &'a Space,
    node: &'a Node,
    port: &str,
) -> Result<Option<SourceText<'a>>> {
    if let Content::Note { .. } = &node.content
        && space
            .links
            .iter()
            .any(|link| link.target.node_id == node.id)
    {
        return note_output(db, root, space, node).map(Some);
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

fn note_output<'a>(
    db: &Connection,
    root: &Dir,
    space: &'a Space,
    note: &'a Node,
) -> Result<SourceText<'a>> {
    let nodes: HashMap<_, _> = space.nodes.iter().map(|node| (node.id, node)).collect();
    let mut inputs: HashMap<_, Vec<_>> = HashMap::new();
    for link in &space.links {
        if link.data_type == DataType::TextContent
            && link.target.port_id == "text"
            && let (Some(&source), Some(&target)) = (
                nodes.get(&link.source.node_id),
                nodes.get(&link.target.node_id),
            )
            && matches!(target.content, Content::Note { .. })
            && readable_link(source, target, link)
        {
            inputs
                .entry(target.id)
                .or_default()
                .push((source, link.source.port_id.as_str()));
        }
    }

    let mut stack = vec![(note, "text")];
    let mut text = String::new();
    let mut includes_site_quote = false;
    let mut leaves = HashMap::new();
    // The saved graph is acyclic. Visit in input order without recursion, with a work
    // budget for shared subgraphs that can be expanded more than once.
    let mut remaining = 50_000;
    while let Some((node, port)) = stack.pop() {
        if remaining == 0 {
            return Err(Error::Limit);
        }
        remaining -= 1;

        if let Content::Note { text: own_text } = &node.content {
            append_text(&mut text, "", own_text, "")?;
            if let Some(links) = inputs.get(&node.id) {
                stack.extend(links.iter().rev().copied());
            }
            continue;
        }

        use std::collections::hash_map::Entry;
        let value = match leaves.entry((node.id, port)) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(direct_text(db, root, &node.content, port)?),
        };
        if let Some(value) = value {
            let (label, unit) = match port {
                "fileCount" => ("File count ", ""),
                "folderSize" => ("Folder size ", " bytes"),
                "imageCount" => ("Image count ", ""),
                "totalSize" => ("Total size ", " bytes"),
                _ => ("", ""),
            };
            append_text(&mut text, label, value, unit)?;
            includes_site_quote |= port == "quote";
        }
    }
    Ok(SourceText {
        text: Cow::Owned(text),
        includes_site_quote,
    })
}

fn append_text(output: &mut String, prefix: &str, text: &str, suffix: &str) -> Result<()> {
    if text.is_empty() {
        return Ok(());
    }
    let separate = !output.is_empty() && !output.ends_with('\n');
    if output.len() + usize::from(separate) + prefix.len() + text.len() + suffix.len()
        > crate::model::MAX_NOTE_BYTES
    {
        return Err(Error::Limit);
    }
    if separate {
        output.push('\n');
    }
    output.push_str(prefix);
    output.push_str(text);
    output.push_str(suffix);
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

pub(super) enum LinkedCollection<'a> {
    Managed(ManagedCollection<'a>),
    Directory(Uuid, directory::FileCollection),
}

impl<'a> LinkedCollection<'a> {
    pub(super) fn from_link(
        project: &Project,
        space: &'a Space,
        node: &'a Node,
        link: &DataLink,
    ) -> Result<Self> {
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
            Self::Directory(_, files) => files.files.len(),
        }
    }

    pub(super) fn revision(&self) -> String {
        match self {
            Self::Managed(files) => files.revision(),
            Self::Directory(_, files) => files.revision.clone(),
        }
    }

    pub(super) fn unavailable_count(&self) -> usize {
        match self {
            Self::Managed(_) => 0,
            Self::Directory(_, files) => files.unavailable_count,
        }
    }

    pub(super) fn files(&self, db: &Connection, range: Range<usize>) -> Result<Vec<SourceFile>> {
        match self {
            Self::Managed(files) => Ok(files
                .assets(db, range)?
                .into_iter()
                .map(SourceFile::Managed)
                .collect()),
            Self::Directory(_, files) => Ok(files.files[range]
                .iter()
                .cloned()
                .map(SourceFile::Directory)
                .collect()),
        }
    }

    pub(super) fn version(&self, db: &Connection, id: Uuid) -> Result<Option<SourceFile>> {
        match self {
            Self::Managed(files) => Ok(files.version(db, id)?.map(SourceFile::Managed)),
            Self::Directory(_, files) => Ok(files
                .files
                .iter()
                .find(|item| item.version_id == id)
                .cloned()
                .map(SourceFile::Directory)),
        }
    }

    pub(super) fn verify_revision(&self, project: &Project) -> Result<()> {
        if let Self::Directory(node_id, old) = self {
            let (space, _, _) = project.read_data_head()?;
            let node = space
                .nodes
                .iter()
                .find(|node| node.id == *node_id)
                .ok_or(Error::Link(
                    "SOURCE_CHANGED",
                    "The source changed. Refresh to read its current version",
                ))?;
            let directory = directory::Directory::from_content(&node.content)?;
            let live = directory::file_collection(&project.root, &directory)?;
            check_source_revision(&live.revision, Some(&old.revision))?;
        }
        Ok(())
    }
}
