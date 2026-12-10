mod css;

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
    ops::Range,
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::bufread::GzDecoder;
use roxmltree::{Document, Node, ParsingOptions};
use serde::Serialize;

use super::source_snapshot::SourceSnapshot;
use crate::{
    AssetFormat, Error, Project, Result,
    assets::publish_export,
    project::{SourceFile, content_redaction::raster::single_jpeg, digest},
};

pub(in crate::project) const MAX_BYTES: u64 = 8 * 1024 * 1024;
pub(in crate::project) const RENDERER: &str = "forge-svg-static-v1/electron-45.4.1";
const SVG: &str = "http://www.w3.org/2000/svg";
const XLINK: &str = "http://www.w3.org/1999/xlink";
const XML: &str = "http://www.w3.org/XML/1998/namespace";
const MAX_DEPTH: usize = 96;

#[derive(Clone, Copy, Serialize)]
pub(in crate::project) struct Viewport {
    pub width: u32,
    pub height: u32,
}

pub(in crate::project) struct PreparedSvg {
    pub bytes: Vec<u8>,
    pub viewport: Viewport,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project) struct StagedSvg {
    pub sha256: String,
    pub staged_sha256: String,
    pub viewport: Viewport,
}

pub(in crate::project) fn stage(
    project: &Project,
    source: &mut SourceFile,
    format: AssetFormat,
    destination: &Path,
) -> Result<StagedSvg> {
    let (bytes, identity) =
        SourceSnapshot::read(project, source, MAX_BYTES, || Ok(()))?.into_parts();
    let PreparedSvg { bytes, viewport } = prepare(format, &bytes)?;
    publish_export(destination, |file| Ok(file.write_all(&bytes)?))?;
    Ok(StagedSvg {
        sha256: identity.sha256,
        staged_sha256: digest(&bytes),
        viewport,
    })
}

pub(in crate::project) fn supported(format: AssetFormat) -> bool {
    matches!(format, AssetFormat::Svg | AssetFormat::Svgz)
}

fn unsupported() -> Error {
    Error::Link(
        "SVG_RENDER_UNSUPPORTED",
        "The SVG needs an unsupported feature or has an incomplete static presentation",
    )
}

pub(in crate::project) fn prepare(format: AssetFormat, source: &[u8]) -> Result<PreparedSvg> {
    if source.len() as u64 > MAX_BYTES {
        return Err(Error::Limit);
    }
    let mut expanded = Vec::new();
    let input = match format {
        AssetFormat::Svg => source,
        AssetFormat::Svgz => {
            let mut gzip = GzDecoder::new(source);
            gzip.by_ref()
                .take(MAX_BYTES + 1)
                .read_to_end(&mut expanded)
                .map_err(|_| unsupported())?;
            if expanded.len() as u64 > MAX_BYTES {
                return Err(Error::Limit);
            }
            if !gzip.get_ref().is_empty() {
                return Err(unsupported());
            }
            &expanded
        }
        _ => return Err(unsupported()),
    };
    let text = std::str::from_utf8(input).map_err(|_| unsupported())?;
    if text.contains("<!DOCTYPE") {
        return Err(unsupported());
    }
    let document = Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 50_000,
        },
    )
    .map_err(|_| unsupported())?;
    let root = document.root_element();
    if !root.has_tag_name((SVG, "svg")) || document.descendants().any(|node| node.is_pi()) {
        return Err(unsupported());
    }
    let viewport = viewport(root)?;
    let mut inventory = Inventory::default();
    inventory.visit(root, 0)?;
    inventory.check(root.id().get())?;

    let root_range = root.range();
    let mut output = Vec::with_capacity(root_range.len());
    let mut start = root_range.start;
    for range in inventory.ignored {
        output.extend_from_slice(&input[start..range.start]);
        start = range.end;
    }
    output.extend_from_slice(&input[start..root_range.end]);
    Ok(PreparedSvg {
        bytes: output,
        viewport,
    })
}

fn editor_namespace(name: &str) -> bool {
    matches!(
        name,
        "http://www.inkscape.org/namespaces/inkscape"
            | "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
            | "http://ns.adobe.com/AdobeIllustrator/10.0/"
            | "http://ns.adobe.com/AdobeSVGViewerExtensions/3.0/"
    )
}

#[derive(Default)]
struct Inventory<'a> {
    ids: BTreeMap<&'a str, u32>,
    edges: BTreeMap<u32, Vec<u32>>,
    refs: Vec<(u32, &'a str)>,
    ignored: Vec<Range<usize>>,
    images: BTreeSet<&'a str>,
    styles: Vec<(&'a str, &'a str)>,
    subjects: Vec<Subject<'a>>,
    filters: u32,
}

struct Subject<'a> {
    node: u32,
    tag: &'a str,
    id: Option<&'a str>,
    classes: &'a str,
}

impl<'a> Inventory<'a> {
    fn visit(&mut self, node: Node<'a, '_>, depth: usize) -> Result<()> {
        if depth >= MAX_DEPTH {
            return Err(Error::Limit);
        }
        let name = node.tag_name();
        let local = name.name();
        if name.namespace().is_some_and(editor_namespace)
            || name.namespace() == Some(SVG) && matches!(local, "metadata" | "title" | "desc")
        {
            self.ignored.push(node.range());
            return Ok(());
        }
        if name.namespace() != Some(SVG) || !element(local) {
            return Err(unsupported());
        }
        if local.starts_with("fe") {
            self.filters += 1;
            if self.filters > 128 {
                return Err(Error::Limit);
            }
        }
        let id = node.id().get();
        self.edges.entry(id).or_default();
        self.subjects.push(Subject {
            node: id,
            tag: local,
            id: node.attribute("id"),
            classes: node.attribute("class").unwrap_or_default(),
        });
        if let Some(parent) = node.parent_element() {
            self.edges.entry(parent.id().get()).or_default().push(id);
        }
        let mut href = false;
        for attr in node.attributes() {
            let key = attr.name();
            let value = attr.value();
            match (attr.namespace(), key) {
                (None, "id") => {
                    if !fragment_id(value) || self.ids.insert(value, id).is_some() {
                        return Err(unsupported());
                    }
                }
                (None, "href") | (Some(XLINK), "href") => {
                    if href {
                        return Err(unsupported());
                    }
                    href = true;
                    if local == "image" {
                        if self.images.insert(value) {
                            if self.images.len() > 32 {
                                return Err(Error::Limit);
                            }
                            check_image(value)?;
                        }
                    } else if matches!(
                        local,
                        "use" | "textPath" | "linearGradient" | "radialGradient" | "pattern"
                    ) {
                        self.refs.push((id, fragment(value)?));
                    } else {
                        return Err(unsupported());
                    }
                }
                (None, "style") => css::declarations(value, |target| {
                    self.refs.push((id, target));
                    Ok(())
                })?,
                (None, "class" | "version" | "role") | (Some(XML), "space" | "lang") => {}
                (None, "type") if local == "style" && value == "text/css" => {}
                (None, "type") if local == "style" => return Err(unsupported()),
                (None, _) if key.starts_with("aria-") || key.starts_with("data-") => {}
                (Some(ns), _) if editor_namespace(ns) => {}
                (None, _) if css::property(key) => {
                    if let Some(target) = css::value(key, value)? {
                        self.refs.push((id, target));
                    }
                }
                (None, _) if geometry(key) => {}
                _ => return Err(unsupported()),
            }
        }
        if matches!(local, "use" | "textPath" | "image") && !href {
            return Err(unsupported());
        }
        if local == "style" {
            for content in node.children() {
                css::stylesheet(
                    content
                        .text()
                        .filter(|_| content.is_text())
                        .ok_or_else(unsupported)?,
                    |subject, target| {
                        if self.styles.len() == 128 {
                            return Err(Error::Limit);
                        }
                        self.styles.push((subject, target));
                        Ok(())
                    },
                )?;
            }
        }
        for child in node.children().filter(Node::is_element) {
            self.visit(child, depth + 1)?;
        }
        Ok(())
    }

    fn check(&mut self, root: u32) -> Result<()> {
        for (source, target) in &self.refs {
            self.edges
                .entry(*source)
                .or_default()
                .push(*self.ids.get(target).ok_or_else(unsupported)?);
        }
        for (selector, target) in &self.styles {
            let target = *self.ids.get(target).ok_or_else(unsupported)?;
            for subject in &self.subjects {
                if css::may_apply(selector, subject.tag, subject.id, subject.classes) {
                    self.edges.entry(subject.node).or_default().push(target);
                }
            }
        }
        expansion(
            root,
            &self.edges,
            &mut BTreeSet::new(),
            &mut BTreeMap::new(),
            0,
        )?;
        Ok(())
    }
}

fn expansion(
    id: u32,
    edges: &BTreeMap<u32, Vec<u32>>,
    active: &mut BTreeSet<u32>,
    done: &mut BTreeMap<u32, u32>,
    depth: usize,
) -> Result<u32> {
    if depth >= MAX_DEPTH {
        return Err(Error::Limit);
    }
    if let Some(&size) = done.get(&id) {
        return Ok(size);
    }
    if !active.insert(id) {
        return Err(unsupported());
    }
    let mut size = 1;
    for &child in edges.get(&id).ok_or_else(unsupported)? {
        size += expansion(child, edges, active, done, depth + 1)?;
        if size > 250_000 {
            return Err(Error::Limit);
        }
    }
    active.remove(&id);
    done.insert(id, size);
    Ok(size)
}

fn fragment_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

fn fragment(value: &str) -> Result<&str> {
    value
        .trim()
        .strip_prefix('#')
        .filter(|name| fragment_id(name))
        .ok_or_else(unsupported)
}

fn check_image(value: &str) -> Result<()> {
    let (format, base64) = value.split_once(',').ok_or_else(unsupported)?;
    let bytes = STANDARD.decode(base64.trim()).map_err(|_| unsupported())?;
    let valid = match format {
        "data:image/png;base64" => static_png(&bytes),
        "data:image/jpeg;base64" => single_jpeg(&bytes),
        _ => false,
    };
    if !valid {
        return Err(unsupported());
    }
    Ok(())
}

fn static_png(bytes: &[u8]) -> bool {
    let Some(mut rest) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    loop {
        let Some((header, data)) = rest.split_at_checked(8) else {
            return false;
        };
        let size = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let Some(next) = size.checked_add(4).and_then(|size| data.get(size..)) else {
            return false;
        };
        match &header[4..] {
            b"acTL" | b"fcTL" | b"fdAT" => return false,
            b"IEND" => return size == 0 && next.is_empty(),
            _ => rest = next,
        }
    }
}

fn viewport(root: Node<'_, '_>) -> Result<Viewport> {
    let view_box = root
        .attribute("viewBox")
        .map(|value| {
            let coordinates = value
                .split(|ch: char| ch.is_ascii_whitespace() || ch == ',')
                .filter(|s| !s.is_empty())
                .map(str::parse::<f64>)
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|_| unsupported())?;
            match coordinates.as_slice() {
                [x, y, w, h]
                    if x.is_finite()
                        && y.is_finite()
                        && w.is_finite()
                        && h.is_finite()
                        && *w > 0.0
                        && *h > 0.0 =>
                {
                    Ok((*w, *h))
                }
                _ => Err(unsupported()),
            }
        })
        .transpose()?;
    let width = dimension(root.attribute("width"))?;
    let height = dimension(root.attribute("height"))?;
    let (width, height) = match (width, height, view_box) {
        (Some(w), Some(h), _) => (w, h),
        (Some(w), None, Some((vw, vh))) => (w, w * vh / vw),
        (None, Some(h), Some((vw, vh))) => (h * vw / vh, h),
        (None, None, Some((w, h))) => (w, h),
        _ => return Err(unsupported()),
    };
    let (width, height) = (width.ceil(), height.ceil());
    if !(1.0..=16_384.0).contains(&width)
        || !(1.0..=16_384.0).contains(&height)
        || width * height > 16_000_000.0
    {
        return Err(Error::Limit);
    }
    Ok(Viewport {
        width: width as u32,
        height: height as u32,
    })
}

fn dimension(value: Option<&str>) -> Result<Option<f64>> {
    let Some(value) = value.map(str::trim) else {
        return Ok(None);
    };
    if value == "100%" {
        return Ok(None);
    }
    let (number, multiplier) = [
        ("px", 1.0),
        ("in", 96.0),
        ("cm", 96.0 / 2.54),
        ("mm", 96.0 / 25.4),
        ("pt", 96.0 / 72.0),
        ("pc", 16.0),
        ("q", 96.0 / 101.6),
    ]
    .into_iter()
    .find_map(|(unit, scale)| value.strip_suffix(unit).map(|number| (number, scale)))
    .unwrap_or((value, 1.0));
    let number = number.parse::<f64>().map_err(|_| unsupported())? * multiplier;
    if number.is_finite() && number > 0.0 {
        Ok(Some(number))
    } else {
        Err(unsupported())
    }
}

fn element(name: &str) -> bool {
    matches!(
        name,
        "svg"
            | "g"
            | "defs"
            | "symbol"
            | "use"
            | "style"
            | "image"
            | "path"
            | "rect"
            | "circle"
            | "ellipse"
            | "line"
            | "polyline"
            | "polygon"
            | "text"
            | "tspan"
            | "textPath"
            | "linearGradient"
            | "radialGradient"
            | "stop"
            | "pattern"
            | "clipPath"
            | "mask"
            | "marker"
            | "filter"
            | "feBlend"
            | "feColorMatrix"
            | "feComponentTransfer"
            | "feComposite"
            | "feConvolveMatrix"
            | "feDiffuseLighting"
            | "feDisplacementMap"
            | "feDistantLight"
            | "feDropShadow"
            | "feFlood"
            | "feFuncA"
            | "feFuncB"
            | "feFuncG"
            | "feFuncR"
            | "feGaussianBlur"
            | "feMerge"
            | "feMergeNode"
            | "feMorphology"
            | "feOffset"
            | "fePointLight"
            | "feSpecularLighting"
            | "feSpotLight"
            | "feTile"
            | "feTurbulence"
    )
}

fn geometry(name: &str) -> bool {
    matches!(
        name,
        "x" | "y"
            | "width"
            | "height"
            | "viewBox"
            | "preserveAspectRatio"
            | "d"
            | "pathLength"
            | "points"
            | "r"
            | "rx"
            | "ry"
            | "cx"
            | "cy"
            | "x1"
            | "y1"
            | "x2"
            | "y2"
            | "dx"
            | "dy"
            | "rotate"
            | "textLength"
            | "lengthAdjust"
            | "startOffset"
            | "method"
            | "spacing"
            | "side"
            | "transform"
            | "offset"
            | "patternUnits"
            | "gradientUnits"
            | "gradientTransform"
            | "spreadMethod"
            | "fx"
            | "fy"
            | "fr"
            | "patternContentUnits"
            | "patternTransform"
            | "clipPathUnits"
            | "maskUnits"
            | "maskContentUnits"
            | "refX"
            | "refY"
            | "markerWidth"
            | "markerHeight"
            | "markerUnits"
            | "orient"
            | "filterUnits"
            | "primitiveUnits"
            | "in"
            | "in2"
            | "result"
            | "mode"
            | "type"
            | "values"
            | "operator"
            | "k1"
            | "k2"
            | "k3"
            | "k4"
            | "order"
            | "kernelMatrix"
            | "divisor"
            | "bias"
            | "targetX"
            | "targetY"
            | "edgeMode"
            | "kernelUnitLength"
            | "preserveAlpha"
            | "surfaceScale"
            | "azimuth"
            | "elevation"
            | "z"
            | "scale"
            | "xChannelSelector"
            | "yChannelSelector"
            | "stdDeviation"
            | "tableValues"
            | "slope"
            | "intercept"
            | "amplitude"
            | "exponent"
            | "radius"
            | "diffuseConstant"
            | "specularConstant"
            | "specularExponent"
            | "pointsAtX"
            | "pointsAtY"
            | "pointsAtZ"
            | "limitingConeAngle"
            | "baseFrequency"
            | "numOctaves"
            | "seed"
            | "stitchTiles"
    )
}
