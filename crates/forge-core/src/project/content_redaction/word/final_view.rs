mod embedded;

use std::collections::BTreeSet;

use quick_xml::{
    NsReader, Writer,
    events::{BytesStart, Event},
    name::{Namespace, ResolveResult},
};

use super::{
    Parts, Result, read_package, relationship_path, supported_part, unavailable, verify_parts,
};
use crate::project::content_redaction::office::{attr, prune, write_package};

const WORD: Namespace<'_> =
    Namespace("http://schemas.openxmlformats.org/wordprocessingml/2006/main");
const RELATIONSHIP: Namespace<'_> =
    Namespace("http://schemas.openxmlformats.org/officeDocument/2006/relationships");

fn thumbnail_part(name: &str) -> bool {
    matches!(
        name,
        "docProps/thumbnail.jpeg" | "docProps/thumbnail.jpg" | "docProps/thumbnail.png"
    )
}

pub(in crate::project) fn detached_metadata_part(name: &str) -> bool {
    thumbnail_part(name)
        || name.strip_prefix("customXml/").is_some_and(|leaf| {
            super::numbered_part(leaf, "item")
                || super::numbered_part(leaf, "itemProps")
                || leaf
                    .strip_prefix("_rels/")
                    .and_then(|part| part.strip_suffix(".rels"))
                    .is_some_and(|part| super::numbered_part(part, "item"))
        })
}

pub(super) fn strip_detached_metadata(parts: &mut Parts) -> Result<bool> {
    if !parts.keys().any(|name| detached_metadata_part(name)) {
        return Ok(false);
    }
    parts.retain(|name, _| !detached_metadata_part(name));
    strip_part_types(parts, detached_metadata_part)?;
    strip_relationships(parts, |part, element| {
        let target = attr(element, "Target")?.ok_or_else(unavailable)?;
        let (kind, is_metadata) = match part {
            "_rels/.rels" => (
                "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail",
                thumbnail_part(target.trim_start_matches('/')),
            ),
            "word/_rels/document.xml.rels" => (
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml",
                target
                    .strip_prefix("../customXml/")
                    .or_else(|| target.strip_prefix("/customXml/"))
                    .is_some_and(|leaf| super::numbered_part(leaf, "item")),
            ),
            _ => return Ok(false),
        };
        if !is_metadata {
            return Ok(false);
        }
        if attr(element, "Type")?.as_deref() != Some(kind)
            || attr(element, "TargetMode")?.is_some_and(|mode| mode != "Internal")
        {
            return Err(unavailable());
        }
        Ok(true)
    })?;
    Ok(true)
}

fn private_part(name: &str) -> bool {
    matches!(
        name,
        "word/comments.xml"
            | "word/commentsExtended.xml"
            | "word/commentsIds.xml"
            | "word/commentsExtensible.xml"
            | "word/people.xml"
    ) || name
        .strip_prefix("word/embeddings/")
        .is_some_and(|leaf| !leaf.contains('/') && leaf.ends_with(".xlsx"))
}

pub(in crate::project) fn prepare_cleaner(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut parts = read_package(bytes, |name| {
        supported_part(name) || private_part(name) || detached_metadata_part(name)
    })?;
    strip_detached_metadata(&mut parts)?;
    let mut body_has_objects = false;
    for (name, xml) in &mut parts {
        let body = name == "word/document.xml";
        if body
            || super::numbered_part(name.strip_prefix("word/").unwrap_or(""), "header")
            || super::numbered_part(name.strip_prefix("word/").unwrap_or(""), "footer")
        {
            let (visible_xml, has_objects) = final_text(xml)?;
            body_has_objects |= body && has_objects;
            *xml = visible_xml;
        }
    }
    if body_has_objects {
        let document = embedded::replace_saved_pictures(&parts)?;
        parts.insert("word/document.xml".into(), document);
    }
    parts.retain(|name, _| !private_part(name));
    strip_part_types(&mut parts, private_part)?;
    strip_relationships(&mut parts, |part, element| {
        Ok(private_part(&relationship_path(part, element)?))
    })?;
    verify_parts(&parts)?;
    write_package(parts)
}

fn strip_part_types(parts: &mut Parts, omit: impl Fn(&str) -> bool) -> Result<()> {
    let types = parts
        .get_mut("[Content_Types].xml")
        .ok_or_else(unavailable)?;
    *types = prune(types, |element| {
        Ok(element.local_name().as_ref() == "Override"
            && attr(element, "PartName")?.is_some_and(|name| omit(name.trim_start_matches('/'))))
    })?;
    Ok(())
}

fn strip_relationships(
    parts: &mut Parts,
    mut omit: impl FnMut(&str, &BytesStart<'_>) -> Result<bool>,
) -> Result<()> {
    let relations: Vec<_> = parts
        .keys()
        .filter(|name| name.ends_with(".rels"))
        .cloned()
        .collect();
    for part in relations {
        let mut removed_ids = BTreeSet::new();
        let clean = prune(&parts[&part], |element| {
            if element.local_name().as_ref() != "Relationship" || !omit(&part, element)? {
                return Ok(false);
            }
            let id = attr(element, "Id")?.ok_or_else(unavailable)?;
            if id.is_empty() || !removed_ids.insert(id) {
                return Err(unavailable());
            }
            Ok(true)
        })?;
        if removed_ids.is_empty() {
            continue;
        }
        if part != "_rels/.rels" {
            let parent = part
                .strip_prefix("word/_rels/")
                .and_then(|leaf| leaf.strip_suffix(".rels"))
                .map(|leaf| format!("word/{leaf}"))
                .ok_or_else(unavailable)?;
            let xml = parts.get(&parent).ok_or_else(unavailable)?;
            verify_unreferenced(xml, &removed_ids)?;
        }
        parts.insert(part, clean);
    }
    Ok(())
}

fn verify_unreferenced(xml: &[u8], removed: &BTreeSet<String>) -> Result<()> {
    let mut reader = NsReader::from_reader(xml);
    loop {
        match reader.read_event().map_err(|_| unavailable())? {
            Event::Start(element) | Event::Empty(element) => {
                for attribute in element.attributes() {
                    let attribute = attribute.map_err(|_| unavailable())?;
                    if reader.resolver().resolve_attribute(attribute.key).0
                        == ResolveResult::Bound(RELATIONSHIP)
                    {
                        let value = quick_xml::escape::unescape(attribute.value.as_ref())
                            .map_err(|_| unavailable())?;
                        if removed.contains(value.as_ref()) {
                            return Err(unavailable());
                        }
                    }
                }
            }
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

fn comment_marker(name: &str) -> bool {
    matches!(
        name,
        "commentRangeStart" | "commentRangeEnd" | "commentReference" | "annotationRef"
    )
}

fn inline_insertion(element: &BytesStart<'_>, reader: &NsReader<&[u8]>) -> Result<()> {
    for attribute in element.attributes() {
        let (namespace, name) = reader
            .resolver()
            .resolve_attribute(attribute.map_err(|_| unavailable())?.key);
        if namespace != ResolveResult::Bound(WORD)
            || !matches!(name.as_ref(), "id" | "author" | "date")
        {
            return Err(unavailable());
        }
    }
    Ok(())
}

#[derive(PartialEq, Eq)]
enum Level {
    Paragraph,
    Insertion,
    Other,
}

fn final_text(xml: &[u8]) -> Result<(Vec<u8>, bool)> {
    let mut reader = NsReader::from_reader(xml);
    let mut writer = Writer::new(Vec::with_capacity(xml.len()));
    let mut levels = Vec::new();
    let mut has_objects = false;
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| unavailable())?;
        let word = namespace == ResolveResult::Bound(WORD);
        match event {
            Event::Start(element) => {
                let name = element.local_name();
                if levels.last() == Some(&Level::Insertion) && (!word || name.as_ref() != "r") {
                    return Err(unavailable());
                }
                match name.as_ref() {
                    "ins" | "del" if word && levels.last() == Some(&Level::Paragraph) => {
                        if name.as_ref() == "ins" {
                            inline_insertion(&element, &reader)?;
                            levels.push(Level::Insertion);
                        } else {
                            reader
                                .read_to_end(element.name())
                                .map_err(|_| unavailable())?;
                        }
                    }
                    name if comment_marker(name) => return Err(unavailable()),
                    _ => {
                        has_objects |= word && name.as_ref() == "object";
                        levels.push(if word && name.as_ref() == "p" {
                            Level::Paragraph
                        } else {
                            Level::Other
                        });
                        writer.write_event(Event::Start(element))?;
                    }
                }
            }
            Event::Empty(element) if word && comment_marker(element.local_name().as_ref()) => {}
            Event::End(element) => {
                if levels.pop().ok_or_else(unavailable)? != Level::Insertion {
                    writer.write_event(Event::End(element))?;
                }
            }
            Event::Text(text) if levels.last() == Some(&Level::Insertion) => {
                if !text.as_ref().bytes().all(|byte| byte.is_ascii_whitespace()) {
                    return Err(unavailable());
                }
            }
            Event::Empty(element) if levels.last() == Some(&Level::Insertion) => {
                if !word || element.local_name().as_ref() != "r" {
                    return Err(unavailable());
                }
                writer.write_event(Event::Empty(element))?;
            }
            Event::Empty(element) if word && element.local_name().as_ref() == "object" => {
                has_objects = true;
                writer.write_event(Event::Empty(element))?;
            }
            Event::Eof if levels.is_empty() => return Ok((writer.into_inner(), has_objects)),
            Event::DocType(_) | Event::PI(_) | Event::Eof => return Err(unavailable()),
            event if levels.last() != Some(&Level::Insertion) => writer.write_event(event)?,
            _ => return Err(unavailable()),
        }
    }
}
