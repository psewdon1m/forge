use std::collections::BTreeSet;

use lopdf::{Dictionary, Document, Object};
use serde::Serialize;

use super::Coverage;

const ENTRY_LIMIT: usize = 64;
const NODE_LIMIT: usize = 256;
const DEPTH_LIMIT: usize = 32;
const TEXT_LIMIT: usize = 4096;

#[derive(Serialize)]
pub(super) struct CatalogAttachments {
    coverage: Coverage,
    entries: Option<usize>,
}

impl CatalogAttachments {
    pub(super) fn stopped(coverage: Coverage) -> Self {
        Self {
            coverage,
            entries: None,
        }
    }

    pub(super) fn read(document: &Document) -> Self {
        match count(document) {
            Ok(entries) => Self {
                coverage: Coverage::Complete,
                entries: Some(entries),
            },
            Err(coverage) => Self::stopped(coverage),
        }
    }
}

fn count(document: &Document) -> Result<usize, Coverage> {
    let catalog = document.catalog().map_err(|_| Coverage::Partial)?;
    let Ok(names) = catalog.get(b"Names") else {
        return Ok(0);
    };
    let names = dictionary(document, names)?;
    let Ok(root) = names.get(b"EmbeddedFiles") else {
        return Ok(0);
    };
    let mut pending = vec![(root, 1)];
    let mut seen = BTreeSet::new();
    let mut keys = BTreeSet::new();
    let mut remaining = NODE_LIMIT;
    while let Some((node, depth)) = pending.pop() {
        if remaining == 0 || depth > DEPTH_LIMIT {
            return Err(Coverage::Limit);
        }
        remaining -= 1;
        let (id, node) = document.dereference(node).map_err(|_| Coverage::Partial)?;
        if id.is_some_and(|id| !seen.insert(id)) {
            return Err(Coverage::Partial);
        }
        let node = node.as_dict().map_err(|_| Coverage::Partial)?;
        match (node.get(b"Kids"), node.get(b"Names")) {
            (Ok(children), Err(_)) => {
                let children = array(document, children)?;
                if children.is_empty() {
                    return Err(Coverage::Partial);
                }
                if children.len() > remaining.saturating_sub(pending.len()) {
                    return Err(Coverage::Limit);
                }
                pending.extend(children.iter().map(|child| (child, depth + 1)));
            }
            (Err(_), Ok(entries)) => {
                let entries = array(document, entries)?;
                if entries.len() % 2 != 0 {
                    return Err(Coverage::Partial);
                }
                if entries.len() / 2 > ENTRY_LIMIT - keys.len() {
                    return Err(Coverage::Limit);
                }
                for pair in entries.chunks_exact(2) {
                    let (_, key) = document
                        .dereference(&pair[0])
                        .map_err(|_| Coverage::Partial)?;
                    let key = key.as_str().map_err(|_| Coverage::Partial)?;
                    if key.len() > TEXT_LIMIT {
                        return Err(Coverage::Limit);
                    }
                    if !keys.insert(key) {
                        return Err(Coverage::Partial);
                    }
                    check_file_spec(document, &pair[1])?;
                }
            }
            _ => return Err(Coverage::Partial),
        }
    }
    Ok(keys.len())
}

fn check_file_spec(document: &Document, value: &Object) -> Result<(), Coverage> {
    let spec = dictionary(document, value)?;
    let Ok(files) = spec.get(b"EF") else {
        return Err(Coverage::Partial);
    };
    let files = dictionary(document, files)?;
    let fields: [&[u8]; 5] = [b"UF", b"F", b"Unix", b"Mac", b"DOS"];
    let stream = fields
        .iter()
        .find_map(|key| files.get(key).ok())
        .ok_or(Coverage::Partial)?;
    let (_, stream) = document
        .dereference(stream)
        .map_err(|_| Coverage::Partial)?;
    let stream = stream.as_stream().map_err(|_| Coverage::Partial)?;
    if stream.dict.get(b"F").is_ok() {
        return Err(Coverage::Partial);
    }
    for key in fields.into_iter().chain([b"Desc".as_slice()]) {
        if let Ok(value) = spec.get(key) {
            let (_, value) = document.dereference(value).map_err(|_| Coverage::Partial)?;
            if value.as_str().is_ok_and(|text| text.len() > TEXT_LIMIT) {
                return Err(Coverage::Limit);
            }
        }
    }
    Ok(())
}

fn dictionary<'a>(document: &'a Document, value: &'a Object) -> Result<&'a Dictionary, Coverage> {
    document
        .dereference(value)
        .and_then(|(_, value)| value.as_dict())
        .map_err(|_| Coverage::Partial)
}

fn array<'a>(document: &'a Document, value: &'a Object) -> Result<&'a [Object], Coverage> {
    document
        .dereference(value)
        .and_then(|(_, value)| value.as_array())
        .map(Vec::as_slice)
        .map_err(|_| Coverage::Partial)
}
