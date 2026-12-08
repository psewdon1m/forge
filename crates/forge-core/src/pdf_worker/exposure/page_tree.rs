use std::collections::BTreeSet;

use lopdf::{Document, Object, ObjectId};

use super::Coverage;

const NODES: usize = 1024;
const DEPTH: usize = 32;

pub(super) struct PageIndex {
    pub(super) ids: Vec<ObjectId>,
    pub(super) coverage: Coverage,
    pub(super) declared: Option<usize>,
}

impl PageIndex {
    pub(super) fn read(document: &Document) -> Self {
        let mut index = Self {
            ids: Vec::new(),
            coverage: Coverage::Partial,
            declared: None,
        };
        let Ok(root) = document
            .catalog()
            .and_then(|catalog| catalog.get(b"Pages"))
            .and_then(Object::as_reference)
        else {
            return index;
        };
        index.declared = document
            .get_dictionary(root)
            .ok()
            .and_then(|dictionary| dictionary.get(b"Count").ok())
            .and_then(|value| document.dereference(value).ok())
            .and_then(|(_, value)| usize::try_from(value.as_i64().ok()?).ok());
        index.coverage = walk(document, root, 0, &mut BTreeSet::new(), &mut index.ids)
            .err()
            .unwrap_or(Coverage::Complete);
        if index.ids.is_empty() && matches!(index.coverage, Coverage::Complete) {
            index.coverage = Coverage::Partial;
        }
        index
    }
}

fn walk(
    document: &Document,
    node: ObjectId,
    depth: usize,
    visited: &mut BTreeSet<ObjectId>,
    pages: &mut Vec<ObjectId>,
) -> Result<(), Coverage> {
    if depth >= DEPTH || visited.len() >= NODES {
        return Err(Coverage::Limit);
    }
    if !visited.insert(node) {
        return Err(Coverage::Partial);
    }
    let dictionary = document
        .get_dictionary(node)
        .map_err(|_| Coverage::Partial)?;
    match dictionary.get(b"Type").and_then(Object::as_name) {
        Ok(b"Page") if depth > 0 => pages.push(node),
        Ok(b"Pages") => {
            let children = dictionary
                .get(b"Kids")
                .and_then(|kids| document.dereference(kids))
                .and_then(|(_, kids)| kids.as_array())
                .map_err(|_| Coverage::Partial)?;
            for child in children {
                walk(
                    document,
                    child.as_reference().map_err(|_| Coverage::Partial)?,
                    depth + 1,
                    visited,
                    pages,
                )?;
            }
        }
        _ => return Err(Coverage::Partial),
    }
    Ok(())
}
