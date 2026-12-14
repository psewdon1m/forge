mod final_view;

use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read},
};

use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use zip::ZipArchive;

use super::office::write_package;
use super::{AssetFormat, Error, Result, raster};

pub(super) const MAX_DOCX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 64 * 1024 * 1024;
type Parts = BTreeMap<String, Vec<u8>>;

pub(in crate::project) use final_view::{detached_metadata_part, prepare_cleaner};

fn unavailable() -> Error {
    Error::Link(
        "REDACTION_OFFICE_UNSUPPORTED",
        "This Word package has content that the private page renderer cannot verify",
    )
}

pub(super) fn prepare_redaction(bytes: &[u8]) -> Result<Option<Vec<u8>>> {
    let mut parts = read_package(bytes, |name| {
        supported_part(name) || detached_metadata_part(name)
    })?;
    let stripped = final_view::strip_detached_metadata(&mut parts)?;
    verify_parts(&parts)?;
    stripped.then(|| write_package(parts)).transpose()
}

fn read_package(bytes: &[u8], accepts: impl Fn(&str) -> bool) -> Result<Parts> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| unavailable())?;
    if archive.len() > 1024 {
        return Err(Error::Limit);
    }
    let mut folded_names = HashSet::new();
    let mut parts = Parts::new();
    let mut remaining = MAX_EXPANDED_BYTES;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| unavailable())?;
        let name = entry.name().map_err(|_| unavailable())?.into_owned();
        if entry.enclosed_name().is_none()
            || entry.is_symlink()
            || entry.encrypted()
            || name.contains(['\\', ':', '%'])
            || name.split('/').any(|part| matches!(part, "." | ".."))
            || !folded_names.insert(name.to_ascii_lowercase())
        {
            return Err(unavailable());
        }
        if entry.is_dir() {
            continue;
        }
        let size = entry.size();
        remaining = remaining.checked_sub(size).ok_or(Error::Limit)?;
        if size > 16 * 1024 * 1024 {
            return Err(Error::Limit);
        }
        if !accepts(&name) {
            return Err(unavailable());
        }
        let mut content = Vec::new();
        entry.by_ref().take(size + 1).read_to_end(&mut content)?;
        if content.len() as u64 != size {
            return Err(unavailable());
        }
        parts.insert(name, content);
    }
    Ok(parts)
}

fn verify_parts(parts: &Parts) -> Result<()> {
    let mut references = Vec::new();
    for (name, content) in parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            verify_xml(name, content, &mut references)?;
        } else {
            let format = if name.ends_with(".png") {
                AssetFormat::Png
            } else {
                AssetFormat::Jpeg
            };
            raster::render(content, format).map_err(|_| unavailable())?;
        }
    }
    if ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]
        .iter()
        .any(|part| !parts.contains_key(*part))
        || references.iter().any(|target| !parts.contains_key(target))
    {
        return Err(unavailable());
    }
    Ok(())
}

fn supported_part(name: &str) -> bool {
    if matches!(
        name,
        "[Content_Types].xml"
            | "_rels/.rels"
            | "word/document.xml"
            | "word/styles.xml"
            | "word/stylesWithEffects.xml"
            | "word/numbering.xml"
            | "word/settings.xml"
            | "word/webSettings.xml"
            | "word/fontTable.xml"
            | "docProps/core.xml"
            | "docProps/app.xml"
            | "docProps/custom.xml"
    ) {
        return true;
    }
    if let Some(leaf) = name.strip_prefix("word/theme/") {
        return numbered_part(leaf, "theme");
    }
    if let Some(leaf) = name.strip_prefix("word/media/") {
        return !leaf.contains('/')
            && matches!(leaf.rsplit_once('.'), Some((_, "png" | "jpg" | "jpeg")));
    }
    let leaf = name.strip_prefix("word/").unwrap_or_default();
    if let Some(part) = leaf
        .strip_prefix("_rels/")
        .and_then(|rest| rest.strip_suffix(".rels"))
    {
        return part == "document.xml"
            || numbered_part(part, "header")
            || numbered_part(part, "footer");
    }
    numbered_part(leaf, "header") || numbered_part(leaf, "footer")
}

fn numbered_part(leaf: &str, prefix: &str) -> bool {
    leaf.strip_prefix(prefix)
        .and_then(|part| part.strip_suffix(".xml"))
        .is_some_and(|number| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn verify_xml(part: &str, xml: &[u8], references: &mut Vec<String>) -> Result<()> {
    let mut reader = Reader::from_reader(xml);
    loop {
        match reader.read_event().map_err(|_| unavailable())? {
            Event::Eof => return Ok(()),
            Event::DocType(_) | Event::PI(_) => return Err(unavailable()),
            Event::Start(element) | Event::Empty(element) => match element.local_name().as_ref() {
                "Relationship" => references.push(relationship(part, &element)?),
                "object" | "OLEObject" | "pict" | "altChunk" | "subDoc" | "control"
                | "AlternateContent" | "fldChar" | "fldSimple" | "instrText" | "delInstrText"
                | "embedRegular" | "embedBold" | "embedItalic" | "embedBoldItalic"
                | "attachedTemplate" | "dataBinding" | "customXml" | "sdt" | "ins" | "del"
                | "moveFrom" | "moveTo" | "pPrChange" | "rPrChange" | "sectPrChange"
                | "tblPrChange" | "tblGridChange" | "trPrChange" | "tcPrChange" | "cellIns"
                | "cellDel" | "cellMerge" | "delText" | "footnoteReference"
                | "endnoteReference" | "commentReference" | "vanish" => return Err(unavailable()),
                _ => {}
            },
            _ => {}
        }
    }
}

fn relationship(part: &str, element: &BytesStart<'_>) -> Result<String> {
    let package_name = relationship_path(part, element)?;
    if !supported_part(&package_name) {
        return Err(unavailable());
    }
    Ok(package_name)
}

fn relationship_path(part: &str, element: &BytesStart<'_>) -> Result<String> {
    let mut target = None;
    for attr in element.attributes() {
        let attr = attr.map_err(|_| unavailable())?;
        match attr.key.local_name().as_ref() {
            "TargetMode"
                if quick_xml::escape::unescape(attr.value.as_ref())
                    .map_err(|_| unavailable())?
                    != "Internal" =>
            {
                return Err(unavailable());
            }
            "Target" => {
                target = Some(
                    quick_xml::escape::unescape(attr.value.as_ref())
                        .map_err(|_| unavailable())?
                        .into_owned(),
                )
            }
            _ => {}
        }
    }
    relationship_target(part, &target.ok_or_else(unavailable)?)
}

fn relationship_target(part: &str, target: &str) -> Result<String> {
    if target.is_empty()
        || target.contains(['\\', ':', '?', '#', '%'])
        || target.starts_with("//")
        || target.split('/').any(|part| matches!(part, "." | ".."))
    {
        return Err(unavailable());
    }
    Ok(if let Some(rooted) = target.strip_prefix('/') {
        rooted.into()
    } else if part.starts_with("word/") {
        format!("word/{target}")
    } else {
        target.to_owned()
    })
}
