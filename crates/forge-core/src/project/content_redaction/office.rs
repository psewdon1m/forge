mod xlsx;

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read, Write},
};

use quick_xml::{
    Reader, Writer,
    events::{BytesStart, Event},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{AssetFormat, Error, Result, raster};

pub(in crate::project) const MAX_OFFICE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 64 * 1024 * 1024;
type Parts = BTreeMap<String, Vec<u8>>;

pub(in crate::project) struct RenderInput {
    pub bytes: Option<Vec<u8>>,
    pub pages: Option<u32>,
    pub sheets: Option<Vec<String>>,
}

pub(in crate::project) fn supported(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Xlsx | AssetFormat::Pptx | AssetFormat::Odt
    )
}

pub(in crate::project) fn prepare(format: AssetFormat, source: &[u8]) -> Result<RenderInput> {
    let mut parts = read_package(source, format)?;
    let stripped = strip_print_metadata(format, &mut parts)?;
    validate_package(format, &parts)?;
    match format {
        AssetFormat::Xlsx => {
            let sheets = xlsx::prepare(&mut parts)?;
            Ok(RenderInput {
                bytes: Some(write_package(parts)?),
                pages: None,
                sheets: Some(sheets),
            })
        }
        AssetFormat::Pptx => {
            let pages = Some(visible_slides(&parts)?);
            Ok(RenderInput {
                bytes: stripped.then(|| write_package(parts)).transpose()?,
                pages,
                sheets: None,
            })
        }
        AssetFormat::Odt => Ok(RenderInput {
            bytes: None,
            pages: None,
            sheets: None,
        }),
        _ => Err(unsupported()),
    }
}

fn unsupported() -> Error {
    Error::Link(
        "REDACTION_OFFICE_UNSUPPORTED",
        "The office package contains an unsafe or unsupported part",
    )
}

fn required<'a>(parts: &'a Parts, name: &str) -> Result<&'a [u8]> {
    parts.get(name).map(Vec::as_slice).ok_or_else(unsupported)
}

fn read_package(bytes: &[u8], format: AssetFormat) -> Result<Parts> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| unsupported())?;
    if zip.len() > 2048 {
        return Err(Error::Limit);
    }
    let mut parts = Parts::new();
    let mut entries = BTreeSet::new();
    let mut remaining = MAX_EXPANDED_BYTES;
    for index in 0..zip.len() {
        let mut part = zip.by_index(index).map_err(|_| unsupported())?;
        let name = part.name().map_err(|_| unsupported())?.into_owned();
        if part.enclosed_name().is_none()
            || part.encrypted()
            || part.is_symlink()
            || name.contains(['\\', ':', '%', '?', '#'])
            || name.split('/').any(|item| matches!(item, "." | ".."))
            || !entries.insert(name.to_ascii_lowercase())
        {
            return Err(unsupported());
        }
        if part.is_dir() {
            continue;
        }
        let length = part.size();
        remaining = remaining.checked_sub(length).ok_or(Error::Limit)?;
        if length > 16 * 1024 * 1024 {
            return Err(Error::Limit);
        }
        if !allowed_part(format, &name) {
            return Err(unsupported());
        }
        let mut payload = Vec::new();
        part.by_ref().take(length + 1).read_to_end(&mut payload)?;
        if payload.len() as u64 != length {
            return Err(unsupported());
        }
        parts.insert(name, payload);
    }
    Ok(parts)
}

fn allowed_part(format: AssetFormat, name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if name.split('/').any(|component| {
        matches!(
            component,
            "externallinks"
                | "activex"
                | "embeddings"
                | "customui"
                | "customxml"
                | "querytables"
                | "pivotcache"
                | "pivottables"
                | "scripts"
                | "basic"
        )
    }) || matches!(name.as_str(), "xl/connections.xml" | "xl/vbaproject.bin")
    {
        return false;
    }
    if excluded_print_part(format, &name) {
        return true;
    }
    let image = name.ends_with(".png") || name.ends_with(".jpeg") || name.ends_with(".jpg");
    if format == AssetFormat::Odt {
        return matches!(
            name.as_str(),
            "mimetype"
                | "content.xml"
                | "styles.xml"
                | "settings.xml"
                | "meta.xml"
                | "meta-inf/manifest.xml"
        ) || image && (name.starts_with("pictures/") || name == "thumbnails/thumbnail.png");
    }
    let root = if format == AssetFormat::Xlsx {
        "xl/"
    } else {
        "ppt/"
    };
    matches!(name.as_str(), "[content_types].xml" | "_rels/.rels")
        || (name.starts_with(root) || name.starts_with("docprops/"))
            && (name.ends_with(".xml") || name.ends_with(".rels") || image)
}

fn excluded_print_part(format: AssetFormat, name: &str) -> bool {
    let root = match format {
        AssetFormat::Xlsx => "xl",
        AssetFormat::Pptx => "ppt",
        _ => return false,
    };
    matches!(
        name,
        "docprops/thumbnail.jpeg" | "docprops/thumbnail.jpg" | "docprops/thumbnail.png"
    ) || name
        .strip_prefix(root)
        .and_then(|name| name.strip_prefix("/printersettings/printersettings"))
        .and_then(|leaf| leaf.strip_suffix(".bin"))
        .is_some_and(|digits| {
            !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn strip_print_metadata(format: AssetFormat, parts: &mut Parts) -> Result<bool> {
    let removed: BTreeSet<_> = parts
        .keys()
        .filter(|part| excluded_print_part(format, &part.to_ascii_lowercase()))
        .cloned()
        .collect();
    if removed.is_empty() {
        return Ok(false);
    }
    for name in &removed {
        parts.remove(name);
    }
    for (name, payload) in parts.iter_mut() {
        if name.ends_with(".rels") {
            *payload = prune(payload, |element| {
                Ok(element.local_name().as_ref() == "Relationship"
                    && removed.contains(&relationship_target(name, element)?))
            })?;
        } else if name == "[Content_Types].xml" {
            *payload = prune(payload, |element| {
                Ok(match element.local_name().as_ref() {
                    "Override" => attr(element, "PartName")?
                        .is_some_and(|value| removed.contains(value.trim_start_matches('/'))),
                    "Default" => attr(element, "ContentType")?
                        .is_some_and(|value| value.ends_with(".printerSettings")),
                    _ => false,
                })
            })?;
        }
    }
    Ok(true)
}

fn validate_package(format: AssetFormat, parts: &Parts) -> Result<()> {
    if format == AssetFormat::Odt {
        if required(parts, "mimetype")? != b"application/vnd.oasis.opendocument.text" {
            return Err(unsupported());
        }
        required(parts, "content.xml")?;
        required(parts, "META-INF/manifest.xml")?;
    } else {
        required(parts, "[Content_Types].xml")?;
        required(parts, "_rels/.rels")?;
    }
    for (name, data) in parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            scan(data, |element| {
                let local = element.local_name();
                if matches!(
                    local.as_ref(),
                    "encryption-data"
                        | "script"
                        | "scripts"
                        | "event-listener"
                        | "event-listeners"
                        | "object-ole"
                        | "plugin"
                        | "applet"
                        | "tracked-changes"
                        | "changed-region"
                        | "dataPilotTable"
                        | "dde-link"
                        | "oleObj"
                        | "control"
                        | "connections"
                        | "externalReferences"
                        | "dataValidations"
                        | "conditionalFormatting"
                        | "tableFormula"
                        | "calculatedColumnFormula"
                        | "totalsRowFormula"
                ) {
                    return Err(unsupported());
                }
                if format == AssetFormat::Xlsx && local.as_ref() == "f" && !worksheet_part(name) {
                    return Err(unsupported());
                }
                if local.as_ref() == "Relationship" {
                    let target = relationship_target(name, element)?;
                    if !parts.contains_key(&target) {
                        return Err(unsupported());
                    }
                    if attr(element, "Type")?
                        .is_some_and(|kind| kind.to_ascii_lowercase().contains("vbaproject"))
                    {
                        return Err(unsupported());
                    }
                }
                if attr(element, "ContentType")?
                    .is_some_and(|mime| mime.to_ascii_lowercase().contains("macroenabled"))
                {
                    return Err(unsupported());
                }
                if format == AssetFormat::Odt
                    && let Some(href) = local_attr(element, "href")?
                    && !href.starts_with('#')
                {
                    let target = target_path(name, &href)?;
                    if !target.starts_with("Pictures/") || !parts.contains_key(&target) {
                        return Err(unsupported());
                    }
                }
                Ok(())
            })?;
        } else if name != "mimetype" {
            let kind = if name.to_ascii_lowercase().ends_with(".png") {
                AssetFormat::Png
            } else {
                AssetFormat::Jpeg
            };
            raster::render(data, kind).map_err(|_| unsupported())?;
        }
    }
    Ok(())
}

pub(super) fn write_package(parts: Parts) -> Result<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, bytes) in parts {
        writer
            .start_file(name, options)
            .map_err(|_| unsupported())?;
        writer.write_all(&bytes)?;
    }
    let bytes = writer.finish().map_err(|_| unsupported())?.into_inner();
    if bytes.len() as u64 > MAX_OFFICE_BYTES {
        return Err(Error::Limit);
    }
    Ok(bytes)
}

fn worksheet_part(path: &str) -> bool {
    path.strip_prefix("xl/worksheets/")
        .is_some_and(|leaf| !leaf.contains('/') && leaf.ends_with(".xml"))
}

pub(super) fn attr(element: &BytesStart<'_>, key: &str) -> Result<Option<String>> {
    let value = element.try_get_attribute(key).map_err(|_| unsupported())?;
    value
        .map(|attribute| unescape(attribute.value.as_ref()))
        .transpose()
}

fn local_attr(element: &BytesStart<'_>, local: &str) -> Result<Option<String>> {
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|_| unsupported())?;
        if attribute.key.local_name().as_ref() == local {
            return Ok(Some(unescape(attribute.value.as_ref())?));
        }
    }
    Ok(None)
}

fn relation_id(element: &BytesStart<'_>) -> Result<String> {
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|_| unsupported())?;
        if attribute.key.local_name().as_ref() == "id" && attribute.key.as_ref().contains(':') {
            return unescape(attribute.value.as_ref());
        }
    }
    Err(unsupported())
}

fn unescape(value: &str) -> Result<String> {
    Ok(quick_xml::escape::unescape(value)
        .map_err(|_| unsupported())?
        .into_owned())
}

fn scan(xml: &[u8], mut visit: impl FnMut(&BytesStart<'_>) -> Result<()>) -> Result<()> {
    let mut reader = Reader::from_reader(xml);
    loop {
        match reader.read_event().map_err(|_| unsupported())? {
            Event::Eof => return Ok(()),
            Event::DocType(_) | Event::PI(_) => return Err(unsupported()),
            Event::Start(element) | Event::Empty(element) => visit(&element)?,
            _ => {}
        }
    }
}

fn relationship_target(part: &str, element: &BytesStart<'_>) -> Result<String> {
    if attr(element, "TargetMode")?.is_some_and(|mode| mode != "Internal") {
        return Err(unsupported());
    }
    let raw = attr(element, "Target")?.ok_or_else(unsupported)?;
    let owner = if part == "_rels/.rels" {
        ""
    } else {
        part.rsplit_once("/_rels/").ok_or_else(unsupported)?.0
    };
    target_path(&format!("{owner}/owner.xml"), &raw)
}

fn target_path(owner: &str, target: &str) -> Result<String> {
    if target.is_empty() || target.starts_with("//") || target.contains(['\\', ':', '?', '#', '%'])
    {
        return Err(unsupported());
    }
    let prefix = owner
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or_default();
    let mut components: Vec<_> = if target.starts_with('/') || prefix.is_empty() {
        Vec::new()
    } else {
        prefix.split('/').collect()
    };
    for part in target.trim_start_matches('/').split('/') {
        match part {
            "." => {}
            ".." => {
                components.pop().ok_or_else(unsupported)?;
            }
            "" => return Err(unsupported()),
            _ => components.push(part),
        }
    }
    Ok(components.join("/"))
}

fn relationships(parts: &Parts, name: &str, category: &str) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    let mut targets = BTreeSet::new();
    scan(required(parts, name)?, |part| {
        if part.local_name().as_ref() == "Relationship"
            && attr(part, "Type")?.is_some_and(|uri| uri.rsplit('/').next() == Some(category))
        {
            let id = attr(part, "Id")?.ok_or_else(unsupported)?;
            let target = relationship_target(name, part)?;
            if !targets.insert(target.clone()) || result.insert(id, target).is_some() {
                return Err(unsupported());
            }
        }
        Ok(())
    })?;
    Ok(result)
}

fn visible_slides(parts: &Parts) -> Result<u32> {
    let links = relationships(parts, "ppt/_rels/presentation.xml.rels", "slide")?;
    let mut ids = BTreeSet::new();
    let mut visible = 0;
    scan(required(parts, "ppt/presentation.xml")?, |element| {
        if element.local_name().as_ref() != "sldId" {
            return Ok(());
        }
        let id = relation_id(element)?;
        let target = links.get(&id).ok_or_else(unsupported)?;
        if !ids.insert(id) {
            return Err(unsupported());
        }
        let mut shown = None;
        scan(required(parts, target)?, |slide| {
            if slide.local_name().as_ref() == "sld" {
                if shown.is_some() {
                    return Err(unsupported());
                }
                shown = Some(match attr(slide, "show")?.as_deref() {
                    None | Some("1" | "true") => true,
                    Some("0" | "false") => false,
                    _ => return Err(unsupported()),
                });
            }
            Ok(())
        })?;
        if shown.ok_or_else(unsupported)? {
            visible += 1;
        }
        Ok(())
    })?;
    if ids.len() != links.len() || !(1..=128).contains(&visible) {
        return Err(unsupported());
    }
    Ok(visible)
}

pub(super) fn prune(
    xml: &[u8],
    mut omit: impl FnMut(&BytesStart<'_>) -> Result<bool>,
) -> Result<Vec<u8>> {
    let mut input = Reader::from_reader(xml);
    let mut output = Writer::new(Vec::with_capacity(xml.len()));
    let mut dropped = 0usize;
    loop {
        let event = input.read_event().map_err(|_| unsupported())?;
        match &event {
            Event::Eof => return Ok(output.into_inner()),
            Event::Start(node) if dropped != 0 || omit(node)? => {
                dropped += 1;
                continue;
            }
            Event::End(_) if dropped != 0 => {
                dropped -= 1;
                continue;
            }
            Event::Empty(node) if dropped != 0 || omit(node)? => continue,
            _ if dropped != 0 => continue,
            _ => {}
        }
        output.write_event(event)?;
    }
}
