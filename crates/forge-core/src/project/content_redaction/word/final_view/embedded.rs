use std::collections::{BTreeMap, BTreeSet};

use roxmltree::{Document, Node, ParsingOptions};

use super::{Parts, Result, private_part, unavailable};
use crate::project::content_redaction::word::relationship_target;

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const VML: &str = "urn:schemas-microsoft-com:vml";
const OLE: &str = "urn:schemas-microsoft-com:office:office";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const OFFICE_RELS: &str = "word/_rels/document.xml.rels";

pub(super) fn replace_saved_pictures(parts: &Parts) -> Result<Vec<u8>> {
    let bytes = parts.get("word/document.xml").ok_or_else(unavailable)?;
    let document = parse(bytes)?;
    let mut objects = document
        .descendants()
        .filter(|node| node.has_tag_name((WORD, "object")))
        .peekable();
    if objects.peek().is_none() {
        return Err(unavailable());
    }
    if document.descendants().any(|node| {
        node.has_tag_name((VML, "shapetype")) && node.attribute("id") == Some("_x0000_t75")
    }) {
        return Err(unavailable());
    }
    let relations = parse(parts.get(OFFICE_RELS).ok_or_else(unavailable)?)?;
    let mut relationships = BTreeMap::new();
    let root = relations.root_element();
    if !root.has_tag_name((PACKAGE, "Relationships")) {
        return Err(unavailable());
    }
    for relation in elements(root)? {
        let id = relation.attribute("Id").ok_or_else(unavailable)?;
        if !relation.has_tag_name((PACKAGE, "Relationship"))
            || relationships.insert(id, relation).is_some()
        {
            return Err(unavailable());
        }
    }
    let mut drawing_ids: BTreeSet<u32> = document
        .descendants()
        .filter(|node| node.has_tag_name((DRAWING, "docPr")))
        .filter_map(|node| node.attribute("id")?.parse().ok())
        .collect();
    let mut id = 1_u32;
    let mut output = Vec::with_capacity(bytes.len());
    let mut offset = 0;
    for (index, object) in objects.enumerate() {
        if index == 64 || object.range().start < offset {
            return Err(unavailable());
        }
        let picture = saved_picture(object, &relationships, parts)?;
        while !drawing_ids.insert(id) {
            id = id.checked_add(1).ok_or_else(unavailable)?;
        }
        let span = object.range();
        output.extend_from_slice(&bytes[offset..span.start]);
        output.extend_from_slice(drawing_xml(id, picture).as_bytes());
        offset = span.end;
    }
    output.extend_from_slice(&bytes[offset..]);
    Ok(output)
}

fn parse(bytes: &[u8]) -> Result<Document<'_>> {
    Document::parse_with_options(
        std::str::from_utf8(bytes).map_err(|_| unavailable())?,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 256_000,
        },
    )
    .map_err(|_| unavailable())
}

fn elements<'a, 'input>(node: Node<'a, 'input>) -> Result<Vec<Node<'a, 'input>>> {
    if node
        .children()
        .any(|child| child.is_text() && child.text().is_some_and(|text| !text.trim().is_empty()))
    {
        return Err(unavailable());
    }
    Ok(node.children().filter(Node::is_element).collect())
}

fn attributes(node: Node<'_, '_>, allowed: &[(Option<&str>, &str)]) -> bool {
    node.attributes()
        .all(|attribute| allowed.contains(&(attribute.namespace(), attribute.name())))
}

struct Picture<'a> {
    image_id: &'a str,
    width: u32,
    height: u32,
}

fn saved_picture<'a>(
    object: Node<'a, '_>,
    relationships: &BTreeMap<&str, Node<'_, '_>>,
    parts: &Parts,
) -> Result<Picture<'a>> {
    if !object
        .parent_element()
        .is_some_and(|parent| parent.has_tag_name((WORD, "r")))
        || !attributes(object, &[(Some(WORD), "dxaOrig"), (Some(WORD), "dyaOrig")])
    {
        return Err(unavailable());
    }
    let [shape, ole] = elements(object)?.try_into().map_err(|_| unavailable())?;
    if !shape.has_tag_name((VML, "shape")) || !ole.has_tag_name((OLE, "OLEObject")) {
        return Err(unavailable());
    }
    if !attributes(
        shape,
        &[
            (None, "id"),
            (None, "type"),
            (None, "style"),
            (Some(OLE), "ole"),
        ],
    ) || shape.attribute("type") != Some("#_x0000_t75")
    {
        return Err(unavailable());
    }
    let shape_id = shape.attribute("id").ok_or_else(unavailable)?;
    if shape_id.is_empty()
        || !attributes(
            ole,
            &[
                (None, "Type"),
                (None, "ProgID"),
                (None, "ShapeID"),
                (None, "DrawAspect"),
                (None, "ObjectID"),
                (Some(REL), "id"),
            ],
        )
        || ole.attribute("Type") != Some("Embed")
        || ole.attribute("ProgID") != Some("Excel.Sheet.12")
        || ole.attribute("ShapeID") != Some(shape_id)
        || !matches!(ole.attribute("DrawAspect"), Some("Content" | "Icon"))
        || !elements(ole)?.is_empty()
    {
        return Err(unavailable());
    }
    let workbook_id = ole.attribute((REL, "id")).ok_or_else(unavailable)?;
    let workbook = target(relationships, workbook_id, "package")?;
    if !private_part(&workbook)
        || !workbook.starts_with("word/embeddings/")
        || !parts.contains_key(&workbook)
    {
        return Err(unavailable());
    }
    let [image] = elements(shape)?.try_into().map_err(|_| unavailable())?;
    if !image.has_tag_name((VML, "imagedata"))
        || !attributes(image, &[(Some(REL), "id"), (Some(OLE), "title")])
        || !elements(image)?.is_empty()
    {
        return Err(unavailable());
    }
    let image_id = image.attribute((REL, "id")).ok_or_else(unavailable)?;
    let image = target(relationships, image_id, "image")?;
    if !image.starts_with("word/media/")
        || !super::super::supported_part(&image)
        || !parts.contains_key(&image)
    {
        return Err(unavailable());
    }
    let (width, height) = inline_size(shape.attribute("style").ok_or_else(unavailable)?)?;
    Ok(Picture {
        image_id,
        width,
        height,
    })
}

fn target(relationships: &BTreeMap<&str, Node<'_, '_>>, id: &str, kind: &str) -> Result<String> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
    {
        return Err(unavailable());
    }
    let relation = relationships.get(id).ok_or_else(unavailable)?;
    if relation
        .attribute("Type")
        .and_then(|value| value.strip_prefix(REL))
        .and_then(|value| value.strip_prefix('/'))
        != Some(kind)
        || !matches!(relation.attribute("TargetMode"), None | Some("Internal"))
    {
        return Err(unavailable());
    }
    relationship_target(
        OFFICE_RELS,
        relation.attribute("Target").ok_or_else(unavailable)?,
    )
}

fn inline_size(style: &str) -> Result<(u32, u32)> {
    let mut width = None;
    let mut height = None;
    for item in style
        .split(';')
        .map(str::trim)
        .filter(|item| !item.is_empty())
    {
        let (name, value) = item.split_once(':').ok_or_else(unavailable)?;
        let dimension = match name.trim() {
            "width" if width.is_none() => &mut width,
            "height" if height.is_none() => &mut height,
            _ => return Err(unavailable()),
        };
        let length = value.trim();
        let (number, scale) = if let Some(value) = length.strip_suffix("pt") {
            (value, 12_700.0)
        } else if let Some(value) = length.strip_suffix("in") {
            (value, 914_400.0)
        } else {
            return Err(unavailable());
        };
        if !number
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
        {
            return Err(unavailable());
        }
        let emu = number.parse::<f64>().map_err(|_| unavailable())? * scale;
        if !(12_700.0..=9_144_000.0).contains(&emu) {
            return Err(unavailable());
        }
        *dimension = Some(emu.round() as u32);
    }
    width.zip(height).ok_or_else(unavailable)
}

fn drawing_xml(
    id: u32,
    Picture {
        image_id,
        width,
        height,
    }: Picture<'_>,
) -> String {
    format!(
        r#"<w:drawing xmlns:w="{WORD}" xmlns:wp="{DRAWING}" xmlns:r="{REL}"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <wp:inline><wp:extent cx="{width}" cy="{height}"/>
        <wp:docPr id="{id}" name="Embedded preview"/>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <pic:pic><pic:nvPicPr><pic:cNvPr id="{id}" name="Embedded preview"/><pic:cNvPicPr/></pic:nvPicPr>
        <pic:blipFill><a:blip r:embed="{image_id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
        <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{width}" cy="{height}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>
        </a:graphicData></a:graphic></wp:inline></w:drawing>"#
    )
}
