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
pub(crate) const INSPECTION: &str = "forge.link-inspection";

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Inspection {
    #[serde(default)]
    pub source_revision: String,
    #[serde(default)]
    pub rows: Vec<InspectionRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Uuid>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InspectionRow {
    host: String,
    level: String,
    coverage: String,
    checked: u64,
    findings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) detail: Option<crate::link_report::Detail>,
}

impl Inspection {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let report: Self = serde_json::from_str(payload)?;
        if report.rows.len() > 1000
            || (!report.source_revision.is_empty()
                && (report.source_revision.len() != 64
                    || !report
                        .source_revision
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit())))
        {
            return Err(Error::Invalid("Invalid link report"));
        }
        for row in &report.rows {
            if let Some(detail) = &row.detail {
                detail.validate()?;
            }
            if row.host.len() > 255
                || (!row.host.is_empty() && url::Host::parse(&row.host).is_err())
                || row.host.starts_with(['-', '.'])
                || !row
                    .host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_[]:".contains(&b))
                || !matches!(row.level.as_str(), "green" | "yellow" | "red")
                || !matches!(row.coverage.as_str(), "Local" | "Page" | "Incomplete")
                || row.findings.len() > 32
                || row.findings.iter().any(|item| {
                    item.len() > 120
                        || !item
                            .split_once(" - ")
                            .is_some_and(|(category, confidence)| {
                                matches!(
                                    category,
                                    "Address"
                                        | "Impersonation"
                                        | "Network"
                                        | "Reputation"
                                        | "Redirect"
                                        | "Disclosure"
                                        | "Phishing"
                                        | "Deception"
                                        | "Downloads"
                                ) && matches!(confidence, "low" | "medium" | "high")
                            })
                })
            {
                return Err(Error::Invalid("Invalid link report fields"));
            }
        }
        Ok(report)
    }

    pub(crate) fn store(self, space: &mut Space, id: Uuid) -> Result<()> {
        let (urls, revision, _) = inspection_inputs(space, id)?;
        if revision != self.source_revision
            || (!urls.is_empty() && self.rows.len() != urls.len())
            || (urls.is_empty() && self.rows.len() > 1)
        {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "Links changed during inspection",
            ));
        }
        let payload = serde_json::to_string(&self)?;
        Self::decode(&payload)?;
        let node = space
            .nodes
            .iter_mut()
            .find(|node| node.id == id)
            .ok_or(Error::Invalid("Missing inspection"))?;
        let Content::Portal {
            payload: target, ..
        } = &mut node.content
        else {
            return Err(Error::Invalid("Choose Link Inspection"));
        };
        *target = payload;
        Ok(())
    }

    pub(crate) fn table(
        space: &Space,
        id: Uuid,
        payload: &str,
    ) -> Result<(Vec<[String; 5]>, Vec<crate::link_report::Detail>)> {
        let report = Self::decode(payload)?;
        if inspection_inputs(space, id)?.1 != report.source_revision {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "Refresh Link Inspection before reading its report",
            ));
        }
        let mut details = Vec::new();
        let rows = report
            .rows
            .into_iter()
            .enumerate()
            .map(|(index, row)| {
                if let Some(detail) = row.detail {
                    details.push(detail);
                }
                [
                    (index + 1).to_string(),
                    row.host,
                    row.level,
                    row.findings.join(", "),
                    format!("{} · {}", row.coverage, row.checked),
                ]
            })
            .collect();
        Ok((rows, details))
    }
}

pub(crate) fn inspection_inputs(
    space: &Space,
    id: Uuid,
) -> Result<(Vec<String>, String, Vec<&'static str>)> {
    if !space.nodes.iter().any(|node| node.id == id && matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == INSPECTION)) {
        return Err(Error::Invalid("Choose Link Inspection"));
    }
    let (urls, origins) = source_addresses(space, id)?;
    if urls.len() > 1000 {
        return Err(Error::Limit);
    }
    let revision = crate::intelligent::sha(&serde_json::to_string(&urls)?);
    Ok((urls, revision, origins))
}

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
    Ok(source_addresses(space, id)?.0)
}

fn source_addresses(space: &Space, id: Uuid) -> Result<(Vec<String>, Vec<&'static str>)> {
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
    let mut origins = Vec::new();
    let mut add = |url: String, origin: &'static str| {
        if seen.insert(url.clone()) {
            urls.push(url);
            origins.push(origin);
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
                    add(url, "saved_transformed");
                }
            }
            TYPE_ID | POOL | INSPECTION => {
                if type_id == TYPE_ID {
                    for link in Sources::decode(payload)?.links {
                        add(link.url, "linked");
                    }
                }
                pending.extend(inputs.get(&id).into_iter().flatten().copied());
            }
            _ => {}
        }
    }
    Ok((urls, origins))
}
