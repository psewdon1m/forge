use std::collections::{BTreeMap, HashMap, HashSet};

use super::*;
use crate::file_filter::{self, Filter, Group};

#[derive(Clone, Copy, Default, Eq, Hash, PartialEq)]
struct Selection<'a> {
    group: Option<Group>,
    extension: Option<&'a str>,
}

impl<'a> Selection<'a> {
    fn narrow(mut self, filter: Filter, port: &'a str) -> Option<Self> {
        match filter {
            Filter::Type => {
                let group = Group::from_id(port)?;
                if self.group.is_some_and(|known| known != group) {
                    return None;
                }
                self.group = Some(group);
            }
            Filter::Extension => {
                if self.extension.is_some_and(|known| known != port) {
                    return None;
                }
                self.extension = Some(port);
            }
        }
        Some(self)
    }

    fn accepts(self, file: &SourceFile) -> bool {
        file.format()
            .and_then(Group::of)
            .is_some_and(|actual| self.group.is_none_or(|group| actual == group))
            && self.extension.is_none_or(|expected| {
                file_filter::extension(file.name())
                    .is_some_and(|actual| actual.eq_ignore_ascii_case(expected))
            })
    }
}

#[derive(Serialize)]
pub struct FilterPort {
    id: String,
    label: String,
    count: usize,
}

#[derive(Default, Serialize)]
pub struct FilterPorts {
    outputs: Vec<FilterPort>,
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

fn ports(filter: Filter, files: Vec<SourceFile>) -> Vec<FilterPort> {
    let mut counts = BTreeMap::<String, usize>::new();
    for file in files {
        let key = match filter {
            Filter::Type => file
                .format()
                .and_then(Group::of)
                .map(|group| group.id().into()),
            Filter::Extension => file_filter::extension(file.name())
                .filter(|suffix| file_filter::extension_format(suffix).is_some())
                .map(str::to_ascii_lowercase),
        };
        if let Some(key) = key {
            *counts.entry(key).or_default() += 1;
        }
    }
    match filter {
        Filter::Type => Group::ports()
            .filter_map(|(id, label)| {
                counts.remove(id).map(|count| FilterPort {
                    id: id.into(),
                    label: label.into(),
                    count,
                })
            })
            .collect(),
        Filter::Extension => counts
            .into_iter()
            .map(|(id, count)| FilterPort {
                label: format!(".{id}"),
                id,
                count,
            })
            .collect(),
    }
}

struct Leaf {
    files: Vec<SourceFile>,
    folder: Option<sources::FolderStamp>,
}

enum Input<'a> {
    Relay(&'a Node, Selection<'a>),
    Link(&'a DataLink, Selection<'a>, bool),
}

pub(super) struct FilterReader<'project, 'a> {
    project: &'project Project,
    space: &'a Space,
    nodes: HashMap<Uuid, &'a Node>,
    inputs: HashMap<Uuid, Vec<&'a DataLink>>,
    leaves: HashMap<(Uuid, &'a str, DataType, bool), Leaf>,
}

impl<'project, 'a> FilterReader<'project, 'a> {
    pub(super) fn new(project: &'project Project, space: &'a Space) -> Self {
        let mut inputs = HashMap::<Uuid, Vec<&DataLink>>::new();
        for link in &space.links {
            inputs.entry(link.target.node_id).or_default().push(link);
        }
        Self {
            project,
            space,
            nodes: space.nodes.iter().map(|node| (node.id, node)).collect(),
            inputs,
            leaves: HashMap::new(),
        }
    }

    pub(super) fn output(&mut self, node: &'a Node, port: &'a str) -> Result<LinkedCollection<'a>> {
        let filter =
            Filter::from_content(&node.content).ok_or(Error::Invalid("Choose a file filter"))?;
        let selection = Selection::default()
            .narrow(filter, port)
            .ok_or(Error::Invalid("Choose a file filter output"))?;
        let (files, folders) = self.collect(node, selection)?;
        LinkedCollection::live(files, folders)
    }

    fn collect(
        &mut self,
        node: &'a Node,
        selection: Selection<'a>,
    ) -> Result<(Vec<SourceFile>, Vec<sources::FolderStamp>)> {
        let mut files = Vec::new();
        let mut folders = BTreeMap::new();
        let mut seen = HashSet::new();
        let mut visited = HashSet::new();
        let mut work = 50_000usize;
        let mut pending = vec![Input::Relay(node, selection)];
        while let Some(input) = pending.pop() {
            work = work.checked_sub(1).ok_or(Error::Limit)?;
            match input {
                Input::Relay(node, selection) => {
                    if !visited.insert((node.id, selection)) {
                        continue;
                    }
                    let pool = matches!(&node.content, Content::Portal { type_id, .. } if type_id == data_links::POOL);
                    pending.extend(
                        self.inputs
                            .get(&node.id)
                            .into_iter()
                            .flatten()
                            .rev()
                            .filter(|link| {
                                link.target.port_id == if pool { "assets" } else { "files" }
                            })
                            .map(|link| Input::Link(link, selection, pool)),
                    );
                }
                Input::Link(link, selection, pool) => {
                    let Some(&source) = self.nodes.get(&link.source.node_id) else {
                        continue;
                    };
                    let file_link = matches!(
                        link.data_type,
                        DataType::FileCollection | DataType::ImageCollection
                    );
                    let pooled_asset = pool && matches!(source.content, Content::Asset { .. });
                    if !(file_link || pooled_asset) {
                        continue;
                    }
                    if let Some(filter) = Filter::from_content(&source.content) {
                        if let Some(narrowed) = selection.narrow(filter, &link.source.port_id) {
                            pending.push(Input::Relay(source, narrowed));
                        }
                        continue;
                    }
                    if matches!(&source.content, Content::Portal { type_id, .. } if type_id == data_links::POOL)
                    {
                        pending.push(Input::Relay(source, selection));
                        continue;
                    }
                    let key = (
                        source.id,
                        link.source.port_id.as_str(),
                        link.data_type,
                        pool,
                    );
                    let leaf = match self.leaves.entry(key) {
                        std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                        std::collections::hash_map::Entry::Vacant(entry) => entry.insert(
                            Self::read_leaf(self.project, self.space, source, link, pool)?,
                        ),
                    };
                    if let Some(folder) = &leaf.folder {
                        folders.entry(source.id).or_insert_with(|| folder.clone());
                    }
                    work = work.checked_sub(leaf.files.len()).ok_or(Error::Limit)?;
                    files.extend(
                        leaf.files
                            .iter()
                            .filter(|file| {
                                selection.accepts(file) && seen.insert(file.version_id())
                            })
                            .cloned(),
                    );
                }
            }
        }
        Ok((files, folders.into_values().collect()))
    }

    fn read_leaf(
        project: &Project,
        space: &'a Space,
        source: &'a Node,
        link: &'a DataLink,
        pool: bool,
    ) -> Result<Leaf> {
        if pool && let Content::Asset { asset } = &source.content {
            validate_asset_ref(
                &mut project.connection.prepare(ASSET_METADATA_QUERY)?,
                asset,
            )?;
            return Ok(Leaf {
                files: vec![SourceFile::Managed(asset.clone())],
                folder: None,
            });
        }
        let collection = if matches!(&source.content, Content::Portal { type_id, .. } if type_id == GALLERY)
            && link.source.port_id == "images"
        {
            LinkedCollection::Managed(ManagedCollection::all_gallery_media(source)?)
        } else {
            LinkedCollection::from_link(project, space, source, link)?
        };
        let folder = match &collection {
            LinkedCollection::Directory(id, files) => Some(sources::FolderStamp::new(*id, files)),
            _ => None,
        };
        Ok(Leaf {
            files: collection.files(&project.connection, 0..collection.len())?,
            folder,
        })
    }
}

impl Project {
    pub fn file_filter_ports(&self) -> Result<BTreeMap<Uuid, FilterPorts>> {
        let (space, _, _) = self.read_data_head()?;
        let mut reader = FilterReader::new(self, &space);
        Ok(space
            .nodes
            .iter()
            .filter_map(|node| {
                let filter = Filter::from_content(&node.content)?;
                let state = match reader.collect(node, Selection::default()) {
                    Ok((files, _)) => {
                        let mut signature = Sha256::new();
                        for file in &files {
                            signature.update(file.version_id().as_bytes());
                        }
                        FilterPorts {
                            outputs: ports(filter, files),
                            revision: format!("{:x}", signature.finalize()),
                            error: None,
                        }
                    }
                    Err(_) => FilterPorts {
                        error: Some("Could not read the connected files."),
                        ..FilterPorts::default()
                    },
                };
                Some((node.id, state))
            })
            .collect())
    }
}
