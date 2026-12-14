mod catalog;
mod page_tree;

use std::collections::BTreeSet;

use lopdf::{
    Dictionary, Object, ObjectId,
    content::{Content, Operation},
};
use serde::Serialize;

use super::{
    Document, LIMIT, LoadOptions, MAX_PDF_BYTES, Read, STREAM_LIMIT, classify, io, restrict_memory,
};

const PAGES: usize = 128;
const STREAMS: usize = 128;
const PAGE_BYTES: usize = 2 * 1024 * 1024;
const OPERATIONS: usize = 16_384;
const MARKS: usize = 1024;
const STACK: usize = 32;
const FINDINGS: usize = 128;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Coverage {
    Complete,
    Partial,
    Limit,
    Unsupported,
    Invalid,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Scan {
    coverage: Coverage,
    pages_checked: usize,
    findings: Vec<Cover>,
    page_tree: PageTree,
    catalog_attachments: catalog::CatalogAttachments,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageTree {
    coverage: Coverage,
    pages: usize,
    declared_pages: Option<usize>,
    visible_boxes: Vec<Option<[f64; 4]>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Cover {
    page: usize,
    paint_operation: usize,
    rectangle: [f64; 4],
    earlier_text_operations: usize,
    earlier_image_operations: usize,
}

pub fn inspect_exposure() -> io::Result<()> {
    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)?;
    let result = if bytes.len() as u64 > MAX_PDF_BYTES {
        Scan::new(Coverage::Limit)
    } else {
        parse(&bytes)
    };
    serde_json::to_writer(io::stdout().lock(), &result).map_err(io::Error::other)
}

impl Scan {
    fn new(coverage: Coverage) -> Self {
        Self {
            coverage,
            pages_checked: 0,
            findings: Vec::new(),
            page_tree: PageTree {
                coverage,
                pages: 0,
                declared_pages: None,
                visible_boxes: Vec::new(),
            },
            catalog_attachments: catalog::CatalogAttachments::stopped(coverage),
        }
    }

    fn partial(&mut self) {
        if matches!(self.coverage, Coverage::Complete) {
            self.coverage = Coverage::Partial;
        }
    }
}

fn parse(bytes: &[u8]) -> Scan {
    let document = match Document::load_mem_with_options(
        bytes,
        LoadOptions {
            strict: true,
            max_decompressed_size: Some(STREAM_LIMIT),
            ..LoadOptions::default()
        },
    ) {
        Ok(document) => document,
        Err(error) => {
            return Scan::new(if classify(error) == LIMIT {
                Coverage::Limit
            } else {
                Coverage::Invalid
            });
        }
    };
    if document.is_encrypted() {
        return Scan::new(Coverage::Unsupported);
    }
    let page_index = page_tree::PageIndex::read(&document);
    let mut scan = Scan::new(page_index.coverage);
    scan.catalog_attachments = catalog::CatalogAttachments::read(&document);
    scan.page_tree.pages = page_index.ids.len();
    scan.page_tree.declared_pages = page_index.declared;
    for (index, page) in page_index.ids.into_iter().take(PAGES + 1).enumerate() {
        if index == PAGES || scan.findings.len() == FINDINGS {
            scan.coverage = Coverage::Limit;
            break;
        }
        let Some((bounds, resources)) = page_context(&document, page) else {
            scan.page_tree.visible_boxes.push(None);
            scan.partial();
            continue;
        };
        scan.page_tree.visible_boxes.push(Some(bounds.0));
        if let Ok(annotations) = document
            .get_object(page)
            .and_then(Object::as_dict)
            .and_then(|dictionary| dictionary.get(b"Annots"))
            && !document
                .dereference(annotations)
                .is_ok_and(|(_, value)| value.as_array().is_ok_and(Vec::is_empty))
        {
            scan.partial();
        }
        let operations = match page_operators(&document, page) {
            Ok(operations) => operations,
            Err(Coverage::Limit) => {
                scan.coverage = Coverage::Limit;
                continue;
            }
            Err(_) => {
                scan.partial();
                continue;
            }
        };
        let found = Page::scan(
            &document,
            resources,
            bounds,
            &operations,
            index + 1,
            &mut scan,
        );
        if found {
            scan.pages_checked += 1;
        }
    }
    if scan.pages_checked == 0 && matches!(scan.coverage, Coverage::Complete) {
        scan.coverage = Coverage::Invalid;
    }
    scan
}

fn page_context(document: &Document, page: ObjectId) -> Option<(Rect, Option<&Dictionary>)> {
    let mut current = Some(page);
    let mut seen = BTreeSet::new();
    let (mut media, mut crop, mut resources) = (None, None, None);
    while let Some(id) = current {
        if !seen.insert(id) || seen.len() > STACK {
            return None;
        }
        let dictionary = document.get_object(id).ok()?.as_dict().ok()?;
        if media.is_none()
            && let Ok(value) = dictionary.get(b"MediaBox")
        {
            media = Some(box_value(document, value)?);
        }
        if crop.is_none()
            && let Ok(value) = dictionary.get(b"CropBox")
        {
            crop = Some(box_value(document, value)?);
        }
        if resources.is_none()
            && let Ok(value) = dictionary.get(b"Resources")
        {
            resources = Some(document.dereference(value).ok()?.1.as_dict().ok()?);
        }
        current = match dictionary.get(b"Parent") {
            Ok(value) => Some(value.as_reference().ok()?),
            Err(_) => None,
        };
    }
    let media = media?;
    Some((
        if let Some(crop) = crop {
            media.intersection(crop)?
        } else {
            media
        },
        resources,
    ))
}

fn box_value(document: &Document, object: &Object) -> Option<Rect> {
    let array = document.dereference(object).ok()?.1.as_array().ok()?;
    let [left, bottom, right, top] = numbers(array)?;
    Rect::new([left, bottom, right, top])
}

fn page_operators(document: &Document, page: ObjectId) -> Result<Vec<Operation>, Coverage> {
    let dictionary = document
        .get_object(page)
        .and_then(Object::as_dict)
        .map_err(|_| Coverage::Partial)?;
    let Ok(contents) = dictionary.get(b"Contents") else {
        return Ok(Vec::new());
    };
    let (_, contents) = document
        .dereference(contents)
        .map_err(|_| Coverage::Partial)?;
    let mut bytes = Vec::new();
    match contents {
        Object::Null => return Ok(Vec::new()),
        Object::Stream(stream) => append_stream(&mut bytes, stream)?,
        Object::Array(streams) => {
            if streams.len() > STREAMS {
                return Err(Coverage::Limit);
            }
            for entry in streams {
                let (_, entry) = document.dereference(entry).map_err(|_| Coverage::Partial)?;
                append_stream(
                    &mut bytes,
                    entry.as_stream().map_err(|_| Coverage::Partial)?,
                )?;
            }
        }
        _ => return Err(Coverage::Partial),
    }
    let content = Content::decode(&bytes)
        .map_err(|_| Coverage::Partial)?
        .operations;
    if content.len() > OPERATIONS {
        return Err(Coverage::Limit);
    }
    Ok(content)
}

fn append_stream(data: &mut Vec<u8>, stream: &lopdf::Stream) -> Result<(), Coverage> {
    if stream.content.len() > PAGE_BYTES {
        return Err(Coverage::Limit);
    }
    let plain = stream.get_plain_content().map_err(|error| {
        if classify(error) == LIMIT {
            Coverage::Limit
        } else {
            Coverage::Partial
        }
    })?;
    if plain.len() + data.len() + 1 > PAGE_BYTES {
        return Err(Coverage::Limit);
    }
    data.extend_from_slice(&plain);
    data.push(b'\n');
    Ok(())
}

#[derive(Clone, Copy)]
struct Rect([f64; 4]);

impl Rect {
    fn new([l, b, r, t]: [f64; 4]) -> Option<Self> {
        [l, b, r, t].into_iter().all(valid).then_some(())?;
        (l != r && b != t).then_some(Self([l.min(r), b.min(t), l.max(r), b.max(t)]))
    }

    fn intersection(self, other: Self) -> Option<Self> {
        let [l, b, r, t] = self.0;
        let [ol, ob, or, ot] = other.0;
        let (l, b, r, t) = (l.max(ol), b.max(ob), r.min(or), t.min(ot));
        (l < r && b < t).then_some(Self([l, b, r, t]))
    }

    fn contains_point(self, [x, y]: [f64; 2]) -> bool {
        let [l, b, r, t] = self.0;
        x > l && x < r && y > b && y < t
    }
}

#[derive(Clone, Copy)]
struct Matrix([f64; 6]);

impl Matrix {
    const IDENTITY: Self = Self([1., 0., 0., 1., 0., 0.]);

    fn point(self, [x, y]: [f64; 2]) -> [f64; 2] {
        let [a, b, c, d, e, f] = self.0;
        [a * x + c * y + e, b * x + d * y + f]
    }

    fn concatenate(self, other: Self) -> Option<Self> {
        let [a, b, c, d, e, f] = self.0;
        let [p, q, r, s, u, v] = other.0;
        let values = [
            a * p + c * q,
            b * p + d * q,
            a * r + c * s,
            b * r + d * s,
            a * u + c * v + e,
            b * u + d * v + f,
        ];
        values.into_iter().all(valid).then_some(Self(values))
    }

    fn translate(self, x: f64, y: f64) -> Option<Self> {
        self.concatenate(Self([1., 0., 0., 1., x, y]))
    }

    fn rectangle(self, [x, y, w, h]: [f64; 4]) -> Option<Rect> {
        let [a, b, c, d, _, _] = self.0;
        if !(b == 0. && c == 0. || a == 0. && d == 0.) {
            return None;
        }
        let [left, bottom] = self.point([x, y]);
        let [right, top] = self.point([x + w, y + h]);
        Rect::new([left, bottom, right, top])
    }
}

#[derive(Clone, Copy)]
struct Graphics {
    transform: Matrix,
    fill_alpha: f64,
    stroke_alpha: f64,
    normal_blend: bool,
    simple_fill: bool,
    clip: Option<Rect>,
    unknown_clip: bool,
    mode: i64,
    leading: f64,
    rise: f64,
    font: Option<Font>,
    horizontal_scale: f64,
}

impl Graphics {
    fn new(bounds: Rect) -> Self {
        Self {
            transform: Matrix::IDENTITY,
            fill_alpha: 1.,
            stroke_alpha: 1.,
            normal_blend: true,
            simple_fill: true,
            clip: Some(bounds),
            unknown_clip: false,
            mode: 0,
            leading: 0.,
            rise: 0.,
            font: None,
            horizontal_scale: 1.,
        }
    }
}

#[derive(Clone, Copy)]
struct Font {
    size: f64,
    horizontal: bool,
}

struct Text {
    line: Matrix,
    position: Option<Matrix>,
}

enum Path {
    Empty,
    Rectangle(Rect),
    Other,
}

enum Paint {
    Text([f64; 2]),
    Image(Rect),
}

struct Page<'a> {
    document: &'a Document,
    resources: Option<&'a Dictionary>,
    state: Graphics,
    graphics_stack: Vec<Graphics>,
    marked_content: Vec<bool>,
    path: Path,
    pending_clip: bool,
    text: Option<Text>,
    painted: Vec<Paint>,
}

impl<'a> Page<'a> {
    fn scan(
        document: &'a Document,
        resources: Option<&'a Dictionary>,
        bounds: Rect,
        operations: &[Operation],
        page: usize,
        scan: &mut Scan,
    ) -> bool {
        let mut state = Self {
            document,
            resources,
            state: Graphics::new(bounds),
            graphics_stack: Vec::new(),
            marked_content: Vec::new(),
            path: Path::Empty,
            pending_clip: false,
            text: None,
            painted: Vec::new(),
        };
        for (index, operation) in operations.iter().enumerate() {
            if let Err(coverage) = state.apply(operation, page, index + 1, scan) {
                if matches!(coverage, Coverage::Limit) {
                    scan.coverage = Coverage::Limit;
                } else {
                    scan.partial();
                }
                return false;
            }
        }
        if !state.graphics_stack.is_empty()
            || state.text.is_some()
            || !state.marked_content.is_empty()
            || state.pending_clip
        {
            scan.partial();
            return false;
        }
        true
    }

    fn apply(
        &mut self,
        operation: &Operation,
        page: usize,
        index: usize,
        scan: &mut Scan,
    ) -> Result<(), Coverage> {
        let operands = &operation.operands;
        match operation.operator.as_str() {
            "q" => {
                if self.graphics_stack.len() == STACK {
                    return Err(Coverage::Limit);
                }
                self.graphics_stack.push(self.state);
            }
            "Q" => self.state = self.graphics_stack.pop().ok_or(Coverage::Partial)?,
            "cm" => {
                let matrix = Matrix(numbers(operands).ok_or(Coverage::Partial)?);
                self.state.transform = self
                    .state
                    .transform
                    .concatenate(matrix)
                    .ok_or(Coverage::Partial)?;
            }
            "gs" => {
                if !self.extended_state(name(operands).ok_or(Coverage::Partial)?) {
                    self.state.normal_blend = false;
                    scan.partial();
                }
            }
            "g" | "rg" | "k" => self.state.simple_fill = true,
            "cs" => {
                self.state.simple_fill = matches!(
                    name(operands),
                    Some(b"DeviceGray" | b"DeviceRGB" | b"DeviceCMYK")
                )
            }
            "sc" | "scn" if operands.iter().any(|value| value.as_float().is_err()) => {
                self.state.simple_fill = false;
                scan.partial();
            }
            "BMC" | "BDC" => {
                if self.marked_content.len() == STACK {
                    return Err(Coverage::Limit);
                }
                let optional =
                    operands.first().and_then(|value| value.as_name().ok()) == Some(b"OC");
                self.marked_content.push(optional);
                if optional {
                    scan.partial();
                }
            }
            "EMC" => {
                self.marked_content.pop().ok_or(Coverage::Partial)?;
            }
            "re" => {
                let rect = numbers(operands).ok_or(Coverage::Partial)?;
                self.path = match (&self.path, self.state.transform.rectangle(rect)) {
                    (Path::Empty, Some(rect)) => Path::Rectangle(rect),
                    _ => Path::Other,
                };
            }
            "m" | "l" | "c" | "v" | "y" => self.path = Path::Other,
            "W" | "W*" => self.pending_clip = true,
            "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                self.fill(page, index, scan)?;
                self.finish_path(scan);
            }
            "S" | "s" | "n" => self.finish_path(scan),
            "BT" => {
                if self.text.is_some() {
                    return Err(Coverage::Partial);
                }
                self.text = Some(Text {
                    line: Matrix::IDENTITY,
                    position: Some(Matrix::IDENTITY),
                });
            }
            "ET" => {
                self.text.take().ok_or(Coverage::Partial)?;
            }
            "Tf" => {
                let [identifier, size] = operands.as_slice() else {
                    return Err(Coverage::Partial);
                };
                let identifier = identifier.as_name().map_err(|_| Coverage::Partial)?;
                let size = f64::from(size.as_float().map_err(|_| Coverage::Partial)?);
                if !valid(size) {
                    return Err(Coverage::Partial);
                }
                self.state.font = resource(self.document, self.resources, b"Font", identifier)
                    .and_then(|font| font.as_dict().ok())
                    .and_then(|font| {
                        let horizontal =
                            match font.get(b"Subtype").and_then(Object::as_name).ok()? {
                                b"Type1" | b"MMType1" | b"TrueType" | b"Type3" => true,
                                b"Type0" => {
                                    font.get(b"Encoding").and_then(Object::as_name).ok()
                                        == Some(b"Identity-H")
                                }
                                _ => return None,
                            };
                        Some(Font { size, horizontal })
                    });
            }
            "Tr" => {
                self.state.mode = operands
                    .first()
                    .and_then(|value| value.as_i64().ok())
                    .ok_or(Coverage::Partial)?;
                if !(0..=7).contains(&self.state.mode) {
                    return Err(Coverage::Partial);
                }
                if self.state.mode >= 4 {
                    self.state.unknown_clip = true;
                    scan.partial();
                }
            }
            "TL" => self.state.leading = operand(operands).ok_or(Coverage::Partial)?,
            "Ts" => self.state.rise = operand(operands).ok_or(Coverage::Partial)?,
            "Tz" => {
                self.state.horizontal_scale = operand(operands).ok_or(Coverage::Partial)? / 100.
            }
            "Tm" => {
                let matrix = Matrix(numbers(operands).ok_or(Coverage::Partial)?);
                let text = self.text.as_mut().ok_or(Coverage::Partial)?;
                text.line = matrix;
                text.position = Some(matrix);
            }
            "Td" | "TD" => {
                let [x, y] = numbers(operands).ok_or(Coverage::Partial)?;
                if operation.operator == "TD" {
                    self.state.leading = -y;
                }
                self.move_text(x, y)?;
            }
            "T*" => self.move_text(0., -self.state.leading)?,
            "Tj" | "TJ" | "'" | "\"" => {
                if matches!(operation.operator.as_str(), "'" | "\"") {
                    self.move_text(0., -self.state.leading)?;
                }
                self.show_text(operands.last().ok_or(Coverage::Partial)?, scan)?;
            }
            "Do" => self.image(name(operands).ok_or(Coverage::Partial)?, scan)?,
            "w" | "J" | "j" | "M" | "d" | "ri" | "i" | "G" | "RG" | "K" | "CS" | "SC" | "SCN"
            | "sc" | "scn" | "Tc" | "Tw" | "h" | "MP" | "DP" | "BX" | "EX" => {}
            _ => scan.partial(),
        }
        Ok(())
    }

    fn drawing_clip(&self) -> Option<Rect> {
        if !self.state.normal_blend
            || self.state.unknown_clip
            || self.marked_content.contains(&true)
        {
            return None;
        }
        self.state.clip
    }

    fn finish_path(&mut self, scan: &mut Scan) {
        if self.pending_clip {
            if let Path::Rectangle(rectangle) = self.path {
                self.state.clip = self
                    .state
                    .clip
                    .and_then(|clip| clip.intersection(rectangle));
            } else {
                self.state.unknown_clip = true;
                scan.partial();
            }
            self.pending_clip = false;
        }
        self.path = Path::Empty;
    }

    fn fill(&self, page: usize, index: usize, scan: &mut Scan) -> Result<(), Coverage> {
        let Some(clip) = self.drawing_clip() else {
            return Ok(());
        };
        if self.state.fill_alpha != 1. {
            return Ok(());
        }
        if !self.state.simple_fill {
            scan.partial();
            return Ok(());
        }
        let rectangle = match self.path {
            Path::Empty => return Ok(()),
            Path::Other => {
                scan.partial();
                return Ok(());
            }
            Path::Rectangle(rectangle) => rectangle,
        };
        let Some(visible) = clip.intersection(rectangle) else {
            return Ok(());
        };
        let (mut text, mut images) = (0, 0);
        for item in &self.painted {
            match item {
                Paint::Text(point) if visible.contains_point(*point) => text += 1,
                Paint::Image(rect) if visible.intersection(*rect).is_some() => images += 1,
                _ => {}
            }
        }
        if text != 0 || images != 0 {
            if scan.findings.len() == FINDINGS {
                return Err(Coverage::Limit);
            }
            scan.findings.push(Cover {
                page,
                paint_operation: index,
                rectangle: visible.0,
                earlier_text_operations: text,
                earlier_image_operations: images,
            });
        }
        Ok(())
    }

    fn move_text(&mut self, x: f64, y: f64) -> Result<(), Coverage> {
        let text = self.text.as_mut().ok_or(Coverage::Partial)?;
        text.line = text.line.translate(x, y).ok_or(Coverage::Partial)?;
        text.position = Some(text.line);
        Ok(())
    }

    fn show_text(&mut self, value: &Object, scan: &mut Scan) -> Result<(), Coverage> {
        let text = self.text.as_mut().ok_or(Coverage::Partial)?;
        let (adjustment, has_glyphs) = first_text(value).ok_or(Coverage::Partial)?;
        if !has_glyphs && adjustment == 0. {
            return Ok(());
        }
        let Some(font) = self.state.font else {
            text.position = None;
            scan.partial();
            return Ok(());
        };
        let position = text.position.take().and_then(|position| {
            if adjustment == 0. {
                Some(position)
            } else if font.horizontal {
                position.translate(
                    -adjustment * font.size * self.state.horizontal_scale / 1000.,
                    0.,
                )
            } else {
                None
            }
        });
        if !has_glyphs {
            text.position = position;
            return Ok(());
        }
        let visible = match self.state.mode {
            0 => self.state.fill_alpha > 0.,
            1 => self.state.stroke_alpha > 0.,
            2 => self.state.fill_alpha > 0. || self.state.stroke_alpha > 0.,
            _ => false,
        };
        let Some(clip) = self.drawing_clip() else {
            return Ok(());
        };
        if !visible || font.size == 0. || self.state.horizontal_scale == 0. {
            return Ok(());
        }
        if let Some(position) = position {
            let point = self
                .state
                .transform
                .point(position.point([0., self.state.rise]));
            if clip.contains_point(point) {
                self.add(Paint::Text(point))?;
            }
        } else {
            scan.partial();
        }
        Ok(())
    }

    fn image(&mut self, name: &[u8], scan: &mut Scan) -> Result<(), Coverage> {
        let Some(object) = resource(self.document, self.resources, b"XObject", name) else {
            scan.partial();
            return Ok(());
        };
        let Ok(stream) = object.as_stream() else {
            return Err(Coverage::Partial);
        };
        if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Image") {
            scan.partial();
            return Ok(());
        }
        if let Some(clip) = self.drawing_clip()
            && self.state.fill_alpha > 0.
        {
            if let Some(rectangle) = self.state.transform.rectangle([0., 0., 1., 1.]) {
                if let Some(visible) = clip.intersection(rectangle) {
                    self.add(Paint::Image(visible))?;
                }
            } else {
                scan.partial();
            }
        }
        Ok(())
    }

    fn add(&mut self, mark: Paint) -> Result<(), Coverage> {
        if self.painted.len() == MARKS {
            return Err(Coverage::Limit);
        }
        self.painted.push(mark);
        Ok(())
    }

    fn extended_state(&mut self, name: &[u8]) -> bool {
        let Some(state) = resource(self.document, self.resources, b"ExtGState", name)
            .and_then(|object| object.as_dict().ok())
        else {
            return false;
        };
        for (label, alpha) in [
            (b"ca".as_slice(), &mut self.state.fill_alpha),
            (b"CA".as_slice(), &mut self.state.stroke_alpha),
        ] {
            if let Ok(value) = state.get(label) {
                let Ok(value) = value.as_float() else {
                    return false;
                };
                if !(0. ..=1.).contains(&value) {
                    return false;
                }
                *alpha = f64::from(value);
            }
        }
        let standard_blend = match state.get(b"BM") {
            Err(_) => true,
            Ok(value) => matches!(value.as_name(), Ok(b"Normal" | b"Compatible")),
        };
        let no_mask = match state.get(b"SMask") {
            Err(_) => true,
            Ok(value) => value.as_name().ok() == Some(b"None"),
        };
        let supported = standard_blend && no_mask;
        if !supported {
            self.state.normal_blend = false;
        }
        supported
    }
}

fn resource<'a>(
    document: &'a Document,
    resources: Option<&'a Dictionary>,
    group: &[u8],
    name: &[u8],
) -> Option<&'a Object> {
    let group = resources?.get(group).ok()?;
    let group = document.dereference(group).ok()?.1.as_dict().ok()?;
    Some(document.dereference(group.get(name).ok()?).ok()?.1)
}

fn first_text(value: &Object) -> Option<(f64, bool)> {
    let items = match value {
        Object::String(bytes, _) => return Some((0., !bytes.is_empty())),
        Object::Array(items) => items,
        _ => return None,
    };
    let mut adjustment = 0.;
    for item in items {
        match item {
            Object::String(bytes, _) if !bytes.is_empty() => return Some((adjustment, true)),
            Object::String(_, _) => {}
            _ => {
                adjustment += f64::from(item.as_float().ok()?);
                if !valid(adjustment) {
                    return None;
                }
            }
        }
    }
    Some((adjustment, false))
}

fn name(operands: &[Object]) -> Option<&[u8]> {
    let [value] = operands else { return None };
    value.as_name().ok()
}

fn operand(operands: &[Object]) -> Option<f64> {
    let [value] = numbers(operands)?;
    Some(value)
}

fn numbers<const N: usize>(operands: &[Object]) -> Option<[f64; N]> {
    if operands.len() != N {
        return None;
    }
    let mut result = [0.; N];
    for (target, value) in result.iter_mut().zip(operands) {
        *target = f64::from(value.as_float().ok()?);
        if !valid(*target) {
            return None;
        }
    }
    Some(result)
}

fn valid(value: f64) -> bool {
    value.is_finite() && value.abs() <= 100_000_000.
}
