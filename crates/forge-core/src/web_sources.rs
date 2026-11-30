use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    Content, Error, Result, Space,
    data_links::{DataType, POOL},
    model::validate_label,
    site,
};

pub(crate) const TYPE_ID: &str = "forge.sources";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Bookmark {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sources {
    #[serde(default)]
    links: Vec<Bookmark>,
}

impl Sources {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let sources: Self =
            serde_json::from_str(payload).map_err(|_| Error::Invalid("Invalid Sources"))?;
        sources.validate()?;
        Ok(sources)
    }

    fn validate(&self) -> Result<()> {
        let mut urls = HashSet::new();
        for bookmark in &self.links {
            site::validate_public_url(&bookmark.url)?;
            if let Some(title) = &bookmark.title {
                validate_label(title)?;
            }
            if !urls.insert(&bookmark.url) {
                return Err(Error::Invalid("This address is already saved in Sources"));
            }
        }
        Ok(())
    }

    pub(crate) fn edit(content: &mut Content, links: Vec<Bookmark>) -> Result<()> {
        let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
        else {
            return Err(Error::Invalid("Choose a Sources node"));
        };
        if type_id != TYPE_ID {
            return Err(Error::Invalid("Choose a Sources node"));
        }
        let sources = Self { links };
        sources.validate()?;
        *payload = serde_json::to_string(&sources)?;
        Ok(())
    }
}

pub(crate) fn count(space: &Space, id: Uuid) -> Result<usize> {
    Ok(urls(space, id)?.len())
}

pub(crate) fn urls(space: &Space, id: Uuid) -> Result<Vec<String>> {
    let nodes: HashMap<_, _> = space
        .nodes
        .iter()
        .map(|node| (node.id, &node.content))
        .collect();
    let mut inputs: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for link in &space.links {
        if link.target.port_id == "links"
            || (link.target.port_id == "assets"
                && (link.data_type == DataType::LinkCollection
                    || nodes.get(&link.source.node_id).is_some_and(|content| {
                        matches!(content, Content::Portal { type_id, .. } if
                        (type_id == POOL && link.source.port_id == "out") ||
                        (type_id == site::TYPE_ID && link.source.port_id == "url"))
                    })))
        {
            inputs
                .entry(link.target.node_id)
                .or_default()
                .push(link.source.node_id);
        }
    }
    let mut pending = VecDeque::from([id]);
    let mut visited = HashSet::new();
    let mut seen = HashSet::new();
    let mut urls = Vec::new();
    let mut add = |url: String| {
        if seen.insert(url.clone()) {
            urls.push(url);
        }
    };
    while let Some(id) = pending.pop_front() {
        if !visited.insert(id) {
            continue;
        }
        let Some(Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        }) = nodes.get(&id).copied()
        else {
            continue;
        };
        match type_id.as_str() {
            site::TYPE_ID => {
                let site = site::Site::decode(payload)?;
                if let Some(url) = site.url.or_else(|| site.reference.map(|page| page.url)) {
                    add(url);
                }
            }
            TYPE_ID | POOL => {
                if type_id == TYPE_ID {
                    for link in Sources::decode(payload)?.links {
                        add(link.url);
                    }
                }
                pending.extend(inputs.get(&id).into_iter().flatten().copied());
            }
            _ => {}
        }
    }
    Ok(urls)
}
