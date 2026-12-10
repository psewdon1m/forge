use quick_xml::{
    Reader, Writer,
    events::{BytesEnd, BytesStart, BytesText, Event},
};
use std::collections::BTreeSet;

use super::{
    Parts, attr, prune, relation_id, relationship_target, relationships, required, scan, unescape,
    unsupported, worksheet_part,
};
use crate::{Error, Result};

pub(super) fn prepare(parts: &mut Parts) -> Result<Vec<String>> {
    const WORKBOOK: &str = "xl/workbook.xml";
    const RELS: &str = "xl/_rels/workbook.xml.rels";
    const TYPES: &str = "[Content_Types].xml";
    let worksheets = relationships(parts, RELS, "worksheet")?;
    let mut ids = BTreeSet::new();
    let mut hidden = BTreeSet::new();
    let mut visible = Vec::new();
    let mut titles = BTreeSet::new();
    let mut sheet_parts = BTreeSet::new();
    let workbook = prune(required(parts, WORKBOOK)?, |sheet| {
        match sheet.local_name().as_ref() {
            "definedNames" | "calcPr" | "bookViews" => Ok(true),
            "sheet" => {
                let id = relation_id(sheet)?;
                let part = worksheets.get(&id).ok_or_else(unsupported)?;
                if !ids.insert(id) || !worksheet_part(part) || !sheet_parts.insert(part.clone()) {
                    return Err(unsupported());
                }
                match attr(sheet, "state")?.as_deref() {
                    None | Some("visible") => {
                        let name = attr(sheet, "name")?.ok_or_else(unsupported)?;
                        if !(1..=31).contains(&name.encode_utf16().count())
                            || name.chars().any(char::is_control)
                            || !titles.insert(name.to_lowercase())
                        {
                            return Err(unsupported());
                        }
                        visible.push((part.clone(), name));
                        Ok(false)
                    }
                    Some("hidden" | "veryHidden") => {
                        hidden.insert(part.clone());
                        Ok(true)
                    }
                    _ => Err(unsupported()),
                }
            }
            _ => Ok(false),
        }
    })?;
    if ids.len() != worksheets.len() || !(1..=128).contains(&visible.len()) {
        return Err(unsupported());
    }
    let mut removed = hidden.clone();
    removed.insert("xl/calcChain.xml".into());
    removed.extend(
        hidden
            .iter()
            .filter_map(|part| part.rsplit_once('/'))
            .map(|(parent, leaf)| format!("{parent}/_rels/{leaf}.rels")),
    );
    let rels = prune(required(parts, RELS)?, |node| {
        Ok(node.local_name().as_ref() == "Relationship"
            && removed.contains(&relationship_target(RELS, node)?))
    })?;
    let types = prune(required(parts, TYPES)?, |node| {
        Ok(node.local_name().as_ref() == "Override"
            && attr(node, "PartName")?
                .is_some_and(|name| removed.contains(name.trim_start_matches('/'))))
    })?;
    parts.insert(WORKBOOK.into(), workbook);
    parts.insert(RELS.into(), rels);
    parts.insert(TYPES.into(), types);
    for part in &removed {
        parts.remove(part);
    }
    for (part, _) in &visible {
        let sheet = static_sheet(required(parts, part)?)?;
        parts.insert(part.clone(), sheet);
    }
    Ok(visible.into_iter().map(|(_, name)| name).collect())
}

fn missing_cache() -> Error {
    Error::Link(
        "REDACTION_FORMULA_REVIEW_REQUIRED",
        "A visible Excel formula has no usable cached result. Recalculate and save it before review.",
    )
}

fn static_sheet(xml: &[u8]) -> Result<Vec<u8>> {
    let xml = prune(xml, |element| {
        Ok(matches!(
            element.local_name().as_ref(),
            "pageSetup" | "rowBreaks" | "colBreaks"
        ))
    })?;
    let mut reader = Reader::from_reader(xml.as_slice());
    let mut writer = Writer::new(Vec::with_capacity(xml.len()));
    loop {
        match reader.read_event().map_err(|_| unsupported())? {
            Event::Eof => break,
            Event::Start(start) if start.local_name().as_ref() == "c" => {
                write_cell(&mut reader, &mut writer, start)?
            }
            event => writer.write_event(event)?,
        }
    }
    let result = writer.into_inner();
    scan(&result, |element| {
        if element.local_name().as_ref() == "f" {
            return Err(missing_cache());
        }
        Ok(())
    })?;
    Ok(result)
}

fn write_cell<'a>(
    reader: &mut Reader<&'a [u8]>,
    writer: &mut Writer<Vec<u8>>,
    start: BytesStart<'a>,
) -> Result<()> {
    let mut content = Vec::new();
    let mut depth = 0usize;
    let mut has_formula = false;
    let mut value = None;
    let end = loop {
        let event = reader.read_event().map_err(|_| unsupported())?;
        match &event {
            Event::Start(node) if depth == 0 && node.local_name().as_ref() == "f" => {
                if has_formula {
                    return Err(missing_cache());
                }
                has_formula = true;
                reader.read_to_end(node.name()).map_err(|_| unsupported())?;
                continue;
            }
            Event::Empty(node) if depth == 0 && node.local_name().as_ref() == "f" => {
                if has_formula {
                    return Err(missing_cache());
                }
                has_formula = true;
                continue;
            }
            Event::Start(node) if depth == 0 && node.local_name().as_ref() == "v" => {
                if value.is_some() {
                    return Err(unsupported());
                }
                let val = reader.read_text(node.name()).map_err(|_| unsupported())?;
                let decoded = unescape(val.as_ref())?;
                let end = BytesEnd::new(node.name().as_ref().to_owned());
                content.push(event);
                content.push(Event::Text(BytesText::new(&decoded).into_owned()));
                content.push(Event::End(end));
                value = Some(decoded);
                continue;
            }
            Event::Start(_) => depth += 1,
            Event::End(_) if depth == 0 => break event,
            Event::End(_) => depth -= 1,
            Event::Eof => return Err(unsupported()),
            _ => {}
        }
        content.push(event);
    };
    if !has_formula {
        writer.write_event(Event::Start(start))?;
        for part in content {
            writer.write_event(part)?;
        }
        writer.write_event(end)?;
        return Ok(());
    }

    let value = value.ok_or_else(missing_cache)?;
    let kind = attr(&start, "t")?;
    let typ = match kind.as_deref() {
        None | Some("n") if value.trim().parse::<f64>().is_ok_and(f64::is_finite) => "n",
        Some("b") if matches!(value.as_str(), "0" | "1") => "b",
        Some("str") => "inlineStr",
        _ => return Err(missing_cache()),
    };
    // A formula cell is replaced by its stored display value. Its style and
    // address survive, but formula-specific metadata and instructions do not.
    let mut cell = BytesStart::new(start.name().as_ref().to_owned());
    let mut attributes = Vec::new();
    for key in ["r", "s"] {
        if let Some(value) = attr(&start, key)? {
            attributes.push((key, value));
        }
    }
    for (key, value) in &attributes {
        cell.push_attribute((*key, value.as_str()));
    }
    cell.push_attribute(("t", typ));
    writer.write_event(Event::Start(cell))?;
    if typ == "inlineStr" {
        let inline = qualified_child(&start, "is");
        let text = qualified_child(&start, "t");
        writer.write_event(Event::Start(BytesStart::new(inline.as_str())))?;
        let mut text_element = BytesStart::new(text.as_str());
        text_element.push_attribute(("xml:space", "preserve"));
        writer.write_event(Event::Start(text_element))?;
        writer.write_event(Event::Text(BytesText::new(&value)))?;
        writer.write_event(Event::End(BytesEnd::new(text.as_str())))?;
        writer.write_event(Event::End(BytesEnd::new(inline.as_str())))?;
    } else {
        let tag = qualified_child(&start, "v");
        writer.write_event(Event::Start(BytesStart::new(tag.as_str())))?;
        writer.write_event(Event::Text(BytesText::new(&value)))?;
        writer.write_event(Event::End(BytesEnd::new(tag.as_str())))?;
    }
    writer.write_event(end)?;
    Ok(())
}

fn qualified_child(parent: &BytesStart<'_>, local: &str) -> String {
    match parent.name().as_ref().rsplit_once(':') {
        Some((prefix, _)) => format!("{prefix}:{local}"),
        None => local.into(),
    }
}
