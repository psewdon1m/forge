use std::{collections::HashMap, time::Instant};

use serde_json::json;

use super::{
    Intelligence, MAX_BLOCKS, Relationship, Status, StructureIssue as Issue, StructureResource,
    containers::Members,
};

const ANALYZER: &str = "Photoshop resource inventory";

pub(super) fn inspect<'data>(
    report: &mut Intelligence,
    file: &str,
    bytes: &'data [u8],
    deadline: Instant,
) -> Members<'data> {
    let mut inventory = Inventory {
        report,
        file,
        deadline,
        large: false,
        members: Members::borrowed(ANALYZER),
        placements: Vec::new(),
        objects: HashMap::new(),
    };
    if let Err(issue) = inventory.scan(bytes) {
        inventory.note(issue);
    }
    inventory.resolve();
    inventory.members.status = if inventory
        .members
        .reasons
        .contains(&Issue::InspectionTimeout)
        || inventory
            .members
            .reasons
            .contains(&Issue::StructureBlockLimit)
    {
        Status::Limit
    } else if inventory
        .members
        .reasons
        .iter()
        .any(|issue| issue.status() == Status::Malformed)
    {
        Status::Malformed
    } else if inventory.members.reasons.is_empty() {
        Status::Complete
    } else {
        Status::Partial
    };
    inventory.members
}

type Outcome<T = ()> = Result<T, Issue>;

#[derive(Clone, Copy, Debug)]
struct Input<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Input<'a> {
    fn take(&mut self, count: usize) -> Option<Self> {
        let (bytes, tail) = self.bytes.split_at_checked(count)?;
        let result = Self {
            bytes,
            offset: self.offset,
        };
        self.bytes = tail;
        self.offset += count;
        Some(result)
    }

    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.bytes.try_into().ok()
    }

    fn number(&mut self, wide: bool) -> Option<usize> {
        if wide {
            usize::try_from(u64::from_be_bytes(self.array()?)).ok()
        } else {
            Some(u32::from_be_bytes(self.array()?) as usize)
        }
    }

    fn padded(&mut self, count: usize, alignment: usize) -> Option<Self> {
        let payload = self.take(count)?;
        self.take((alignment - count % alignment) % alignment)?;
        Some(payload)
    }

    fn section(&mut self, wide: bool) -> Option<Self> {
        let count = self.number(wide)?;
        self.take(count)
    }

    fn pascal(&mut self, alignment: usize) -> Option<&'a [u8]> {
        let count = usize::from(self.array::<1>()?[0]);
        let data = self.take(count)?.bytes;
        self.take((alignment - (count + 1) % alignment) % alignment)?;
        Some(data)
    }

    fn unicode(&mut self) -> Option<&'a [u8]> {
        let count = self.number(false)?.checked_mul(2)?;
        Some(self.take(count)?.bytes)
    }

    fn class_id(&mut self) -> Option<&'a [u8]> {
        let count = self.number(false)?;
        Some(self.take(if count == 0 { 4 } else { count })?.bytes)
    }

    fn padding(&self, maximum: usize) -> bool {
        self.bytes.len() <= maximum && self.bytes.iter().all(|byte| *byte == 0)
    }

    fn tag(&mut self, large: bool, alignment: usize) -> Option<([u8; 4], Self)> {
        let signature = self.array::<4>()?;
        if !matches!(&signature, b"8BIM" | b"8B64") {
            return None;
        }
        let key = self.array::<4>()?;
        let wide = large
            && matches!(
                &key,
                b"LMsk"
                    | b"Lr16"
                    | b"Lr32"
                    | b"Layr"
                    | b"Mt16"
                    | b"Mt32"
                    | b"Mtrn"
                    | b"Alph"
                    | b"FMsk"
                    | b"lnk2"
                    | b"lnk3"
                    | b"lnkE"
                    | b"FEid"
                    | b"FXid"
                    | b"FELS"
                    | b"PxSD"
                    | b"pths"
                    | b"extd"
                    | b"extn"
                    | b"cinf"
                    | b"artd"
            );
        let length = self.number(wide)?;
        Some((key, self.padded(length, alignment)?))
    }
}

#[derive(Clone)]
enum Object {
    Reference(String),
    Unreadable,
}

struct Inventory<'report, 'data> {
    report: &'report mut Intelligence,
    file: &'report str,
    deadline: Instant,
    large: bool,
    members: Members<'data>,
    placements: Vec<(String, Option<Vec<u8>>)>,
    objects: HashMap<&'data [u8], Option<Object>>,
}

impl<'data> Inventory<'_, 'data> {
    fn note(&mut self, issue: Issue) {
        if !self.members.reasons.contains(&issue) {
            self.members.reasons.push(issue);
        }
    }

    fn scan(&mut self, bytes: &'data [u8]) -> Outcome {
        let mut input = Input { bytes, offset: 0 };
        let header = input.take(26).ok_or(Issue::PhotoshopHeaderInvalid)?;
        self.large = match header.bytes.get(4..12) {
            Some(b"\0\x01\0\0\0\0\0\0") => false,
            Some(b"\0\x02\0\0\0\0\0\0") => true,
            _ => return Err(Issue::PhotoshopHeaderInvalid),
        };
        let mut fields = header;
        fields.take(12).ok_or(Issue::PhotoshopHeaderInvalid)?;
        let channels = u16::from_be_bytes(fields.array().ok_or(Issue::PhotoshopHeaderInvalid)?);
        let height = fields.number(false).ok_or(Issue::PhotoshopHeaderInvalid)?;
        let width = fields.number(false).ok_or(Issue::PhotoshopHeaderInvalid)?;
        let depth = u16::from_be_bytes(fields.array().ok_or(Issue::PhotoshopHeaderInvalid)?);
        let max_edge = if self.large { 300_000 } else { 30_000 };
        if !(1..=56).contains(&channels)
            || !(1..=max_edge).contains(&width)
            || !(1..=max_edge).contains(&height)
            || !matches!(depth, 1 | 8 | 16 | 32)
        {
            return Err(Issue::PhotoshopHeaderInvalid);
        }
        let node = self.node(self.file, "File header", "header", header, None)?;
        self.report.fact(
            &node,
            ANALYZER,
            "Photoshop version",
            json!(if self.large { "PSB" } else { "PSD" }),
        );
        self.report
            .fact(&node, ANALYZER, "Canvas dimensions", json!([width, height]));
        self.report
            .fact(&node, ANALYZER, "Channel count", json!(channels));
        self.report.fact(&node, ANALYZER, "Bit depth", json!(depth));
        let color = input.section(false).ok_or(Issue::PhotoshopSectionInvalid)?;
        if !color.bytes.is_empty() {
            self.node(self.file, "Color mode data", "colorMode", color, None)?;
        }
        let resources = input.section(false).ok_or(Issue::PhotoshopSectionInvalid)?;
        if let Err(issue) = self.image_resources(resources) {
            self.note(issue);
        }
        let layers = input
            .section(self.large)
            .ok_or(Issue::PhotoshopSectionInvalid)?;
        if !layers.bytes.is_empty()
            && let Err(issue) = self.layer_and_mask(layers)
        {
            self.note(issue);
        }
        let mut composite = input;
        let compression = match composite.array::<2>() {
            Some([0, code @ 0..=3]) => code,
            _ => return Err(Issue::PhotoshopSectionInvalid),
        };
        let id = self.node(self.file, "Saved composite", "composite", input, None)?;
        self.report
            .fact(&id, ANALYZER, "Declared compression", json!(compression));
        self.report
            .coverage(self.file, "Photoshop pixel decoding", Status::Unsupported);
        Ok(())
    }

    fn node(
        &mut self,
        parent: &str,
        name: &str,
        kind: &str,
        block: Input<'_>,
        visible: Option<bool>,
    ) -> Outcome<String> {
        if Instant::now() >= self.deadline {
            return Err(Issue::InspectionTimeout);
        }
        if self.report.resources.len() >= MAX_BLOCKS
            || !self
                .report
                .block(self.file, name, block.offset, block.bytes.len())
        {
            return Err(Issue::StructureBlockLimit);
        }
        let id = format!("{}:photoshop:{kind}:{}", self.file, block.offset);
        self.report.resources.push(StructureResource {
            id: id.clone(),
            name: name.into(),
            kind: kind.into(),
            offset: block.offset,
            bytes: block.bytes.len(),
            visible,
        });
        self.relate(parent, &id, "contains");
        Ok(id)
    }

    fn relate(&mut self, from: &str, to: &str, kind: &str) {
        self.report.relationships.push(Relationship {
            from: from.into(),
            to: to.into(),
            kind: kind.into(),
            role: None,
        });
    }

    fn image_resources(&mut self, mut input: Input<'data>) -> Outcome {
        let parent = self.node(self.file, "Image resources", "imageResources", input, None)?;
        while !input.bytes.is_empty() {
            let (code, data) = read_resource(&mut input).ok_or(Issue::PhotoshopSectionInvalid)?;
            let (label, export) = match code {
                1028 => ("IPTC", Some(("iptc.bin", data.bytes))),
                1033 | 1036 => (
                    "Thumbnail",
                    thumbnail(data.bytes).map(|bytes| ("thumbnail.jpg", bytes)),
                ),
                1039 => ("ICC profile", Some(("profile.icc", data.bytes))),
                1057 => ("Version information", None),
                1058 | 1059 => (
                    "EXIF",
                    Some((
                        "exif.tiff",
                        data.bytes.strip_prefix(b"Exif\0\0").unwrap_or(data.bytes),
                    )),
                ),
                1060 => ("XMP", Some(("metadata.xmp", data.bytes))),
                _ => ("Resource", None),
            };
            let name = format!("{label} ({code})");
            let node = self.node(&parent, &name, "imageResource", data, None)?;
            if let Some((name, bytes)) = export.filter(|(_, bytes)| !bytes.is_empty()) {
                let member = self.members.add_borrowed(name.into(), bytes);
                self.members.references.insert(member, vec![node]);
            }
        }
        Ok(())
    }

    fn layer_and_mask(&mut self, mut input: Input<'data>) -> Outcome {
        let parent = self.node(self.file, "Layers and masks", "layerAndMask", input, None)?;
        let main = input
            .section(self.large)
            .ok_or(Issue::PhotoshopSectionInvalid)?;
        if !main.bytes.is_empty()
            && let Err(issue) = self.layers(&parent, "Layer information", main)
        {
            self.note(issue);
        }
        if input.bytes.is_empty() {
            return Ok(());
        }
        // Some writers omit an empty global mask and start directly at the tagged blocks.
        if !input.bytes.starts_with(b"8BIM") && !input.bytes.starts_with(b"8B64") {
            let mask = input.section(false).ok_or(Issue::PhotoshopSectionInvalid)?;
            if !mask.bytes.is_empty() {
                self.node(&parent, "Global layer mask", "globalMask", mask, None)?;
            }
        }
        while !input.padding(3) {
            let (key, data) = input
                .tag(self.large, 4)
                .ok_or(Issue::PhotoshopSectionInvalid)?;
            let result = match &key {
                b"Layr" => self.layers(&parent, "Alternate layer information", data),
                b"Lr16" => self.layers(&parent, "16-bit layer information", data),
                b"Lr32" => self.layers(&parent, "32-bit layer information", data),
                b"lnkD" | b"lnk2" | b"lnk3" | b"lnkE" => self.linked_objects(&parent, data),
                _ => self
                    .node(&parent, &tag_label(key), "globalLayerTag", data, None)
                    .map(|_| ()),
            };
            if let Err(issue) = result {
                self.note(issue);
                if issue.status() == Status::Limit {
                    return Err(issue);
                }
            }
        }
        Ok(())
    }

    fn layers(&mut self, parent: &str, label: &str, mut input: Input<'data>) -> Outcome {
        let container = self.node(parent, label, "layerInfo", input, None)?;
        let count = i16::from_be_bytes(input.array().ok_or(Issue::PhotoshopLayerInvalid)?);
        let total = usize::from(count.unsigned_abs());
        self.report
            .fact(&container, ANALYZER, "Declared layer records", json!(total));
        self.report.fact(
            &container,
            ANALYZER,
            "Merged transparency flag",
            json!(count < 0),
        );
        if total > MAX_BLOCKS {
            return Err(Issue::StructureBlockLimit);
        }
        let mut records = Vec::with_capacity(total);
        for _ in 0..total {
            records.push(read_layer(&mut input, self.large).ok_or(Issue::PhotoshopLayerInvalid)?);
        }
        for layer in &mut records {
            layer.image_data = input
                .take(layer.channel_bytes)
                .ok_or(Issue::PhotoshopLayerInvalid)?;
        }
        if !input.padding(3) {
            self.note(Issue::PhotoshopLayerInvalid);
        }

        let mut groups = vec![(container, true)];
        for (index, layer) in records.into_iter().enumerate().rev() {
            let (parent, parent_visible) = groups.last().expect("root layer group");
            let tags = LayerTags::read(layer.tags, self.large);
            if tags.invalid {
                self.note(Issue::PhotoshopLayerInvalid);
            }
            if tags.unsupported {
                self.note(Issue::PhotoshopDescriptorUnsupported);
            }
            let (kind, label) = if matches!(tags.divider, 1 | 2) {
                ("layerGroup", "Layer group")
            } else if tags.divider == 3 {
                ("groupBoundary", "Group boundary")
            } else if tags.smart {
                ("smartObjectLayer", "Smart-object layer")
            } else {
                ("layer", "Layer")
            };
            let visible = *parent_visible && layer.visible && tags.divider != 3;
            let node = self.node(
                parent,
                &format!("{label} {}", index + 1),
                kind,
                layer.record,
                Some(visible),
            )?;
            self.report.fact(
                &node,
                ANALYZER,
                "Bounds (top, left, bottom, right)",
                json!(layer.bounds),
            );
            self.report.fact(
                &node,
                ANALYZER,
                "Layer visibility flag",
                json!(layer.visible),
            );
            self.report
                .fact(&node, ANALYZER, "Channel count", json!(layer.channel_count));
            if !layer.image_data.bytes.is_empty() {
                self.report.fact(
                    &node,
                    ANALYZER,
                    "Channel data range",
                    json!({
                        "offset": layer.image_data.offset, "bytes": layer.image_data.bytes.len()
                    }),
                );
            }
            if layer.has_mask {
                self.report
                    .fact(&node, ANALYZER, "Pixel layer mask", json!(true));
            }
            if let Some(layer_id) = tags.layer_id {
                self.report
                    .fact(&node, ANALYZER, "Layer ID", json!(layer_id));
            }
            if tags.smart {
                self.placements.push((node.clone(), tags.identifier));
            }
            match tags.divider {
                1 | 2 => groups.push((node, visible)),
                3 if groups.len() > 1 => {
                    groups.pop();
                }
                3 => self.note(Issue::PhotoshopLayerInvalid),
                _ => {}
            }
        }
        if groups.len() != 1 {
            self.note(Issue::PhotoshopLayerInvalid);
        }
        Ok(())
    }

    fn linked_objects(&mut self, parent: &str, mut input: Input<'data>) -> Outcome {
        let container = self.node(
            parent,
            "Linked object records",
            "linkedObjects",
            input,
            None,
        )?;
        while !input.padding(3) {
            let size = input
                .number(true)
                .ok_or(Issue::PhotoshopLinkedObjectInvalid)?;
            let record = input
                .padded(size, 4)
                .ok_or(Issue::PhotoshopLinkedObjectInvalid)?;
            let (kind, unique, data) =
                read_linked(record).ok_or(Issue::PhotoshopLinkedObjectInvalid)?;
            let object = match kind {
                b"liFD" => {
                    let node = self.node(
                        &container,
                        "Embedded smart object",
                        "embeddedSmartObject",
                        record,
                        None,
                    )?;
                    match data {
                        Ok(payload) => {
                            let name = format!(
                                "smart-object-{}.{}",
                                payload.offset,
                                embedded_suffix(payload.bytes)
                            );
                            let member = self.members.add_borrowed(name, payload.bytes);
                            self.members.references.insert(member, vec![node.clone()]);
                            Object::Reference(node)
                        }
                        Err(issue) => {
                            self.note(issue);
                            Object::Unreadable
                        }
                    }
                }
                b"liFE" | b"liFA" => {
                    let role = if kind == b"liFA" {
                        "alias"
                    } else {
                        "external file"
                    };
                    let node = self.node(
                        &container,
                        "External smart-object reference",
                        "externalSmartObject",
                        record,
                        None,
                    )?;
                    self.report
                        .fact(&node, ANALYZER, "External dependency", json!(role));
                    if kind == b"liFE"
                        && let Ok(mut descriptor_input) = data
                    {
                        let path = descriptor(&mut descriptor_input, Some(b"fullPath"))
                            .flatten()
                            .map_or("unspecified", locator_class);
                        self.report
                            .fact(&node, ANALYZER, "Locator class", json!(path));
                    }
                    self.note(Issue::ExternalResourceReferenceDetected);
                    Object::Reference(node)
                }
                _ => return Err(Issue::PhotoshopLinkedObjectInvalid),
            };
            if self.objects.insert(unique, Some(object)).is_some() {
                self.objects.insert(unique, None);
                self.note(Issue::PhotoshopLinkUnresolved);
            }
        }
        Ok(())
    }

    fn resolve(&mut self) {
        for (layer, unique) in std::mem::take(&mut self.placements) {
            match unique
                .as_deref()
                .and_then(|id| self.objects.get(id))
                .and_then(Option::as_ref)
                .cloned()
            {
                Some(Object::Reference(target)) => self.relate(&layer, &target, "references"),
                Some(Object::Unreadable) | None => self.note(Issue::PhotoshopLinkUnresolved),
            }
        }
    }
}

fn read_resource<'a>(input: &mut Input<'a>) -> Option<(u16, Input<'a>)> {
    if input.array::<4>()? != *b"8BIM" {
        return None;
    }
    let id = u16::from_be_bytes(input.array()?);
    input.pascal(2)?;
    let count = input.number(false)?;
    Some((id, input.padded(count, 2)?))
}

fn thumbnail(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.get(..4)? != [0, 0, 0, 1] {
        return None;
    }
    let size = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?) as usize;
    let payload = bytes.get(28..)?.get(..size)?;
    (payload.starts_with(b"\xff\xd8\xff") && payload.ends_with(b"\xff\xd9")).then_some(payload)
}

fn tag_label(tag: [u8; 4]) -> String {
    let label = match &tag {
        b"FMsk" => "Filter mask",
        b"LMsk" => "Alternate user mask",
        b"Pat2" | b"Patt" | b"Pat3" => "Patterns",
        b"Mtrn" | b"Mt16" | b"Mt32" => "Merged transparency",
        _ => return "Additional layer data".into(),
    };
    format!(
        "{label} ({})",
        std::str::from_utf8(&tag).expect("known tag")
    )
}

struct Layer<'a> {
    record: Input<'a>,
    bounds: [i32; 4],
    channel_count: usize,
    channel_bytes: usize,
    image_data: Input<'a>,
    visible: bool,
    has_mask: bool,
    tags: Input<'a>,
}

fn read_layer<'a>(input: &mut Input<'a>, large: bool) -> Option<Layer<'a>> {
    let mut record = *input;
    let bounds = [
        i32::from_be_bytes(input.array()?),
        i32::from_be_bytes(input.array()?),
        i32::from_be_bytes(input.array()?),
        i32::from_be_bytes(input.array()?),
    ];
    let channel_count = usize::from(u16::from_be_bytes(input.array()?));
    if channel_count > 64 {
        return None;
    }
    let mut channel_bytes = 0usize;
    for _ in 0..channel_count {
        input.take(2)?;
        channel_bytes = channel_bytes.checked_add(input.number(large)?)?;
    }
    if input.array::<4>()? != *b"8BIM" {
        return None;
    }
    input.take(6)?;
    let visible = input.array::<1>()?[0] & 2 == 0;
    input.take(1)?;
    let mut extra = input.section(false)?;
    let record_size = input.offset - record.offset;
    let record = record.take(record_size)?;
    let has_mask = !extra.section(false)?.bytes.is_empty();
    extra.section(false)?;
    extra.pascal(4)?;
    Some(Layer {
        record,
        bounds,
        channel_count,
        channel_bytes,
        image_data: Input {
            bytes: &[],
            offset: 0,
        },
        visible,
        has_mask,
        tags: extra,
    })
}

#[derive(Default)]
struct LayerTags {
    divider: u32,
    layer_id: Option<u32>,
    smart: bool,
    identifier: Option<Vec<u8>>,
    unsupported: bool,
    invalid: bool,
}

impl LayerTags {
    fn read(mut tags: Input<'_>, large: bool) -> Self {
        let mut result = Self::default();
        let mut modern = false;
        for _ in 0..MAX_BLOCKS {
            if tags.padding(1) {
                return result;
            }
            let Some((key, mut data)) = tags.tag(large, 1) else {
                result.invalid = true;
                return result;
            };
            match &key {
                b"lsct" | b"lsdk" => {
                    result.divider = data.array().map(u32::from_be_bytes).unwrap_or(0)
                }
                b"lyid" => result.layer_id = data.array().map(u32::from_be_bytes),
                b"plLd" | b"PlLd" if !modern => {
                    result.smart = true;
                    let header = data.array::<8>();
                    result.identifier = (header == Some(*b"plcL\0\0\0\x03"))
                        .then(|| data.pascal(1))
                        .flatten()
                        .filter(|id| !id.is_empty())
                        .map(<[u8]>::to_vec);
                }
                b"SoLd" | b"SoLE" => {
                    result.smart = true;
                    modern = true;
                    result.identifier = smart_identifier(data);
                    result.unsupported |= result.identifier.is_none();
                }
                _ => {}
            }
        }
        result.invalid = true;
        result
    }
}

fn read_linked(mut record: Input<'_>) -> Option<(&[u8], &[u8], Outcome<Input<'_>>)> {
    let kind = record.take(4)?.bytes;
    let version = record.number(false)?;
    if !(1..=8).contains(&version) {
        return None;
    }
    let id = record.pascal(1)?;
    if id.is_empty() {
        return None;
    }
    record.unicode()?;
    record.take(8)?;
    let length = record.number(true)?;
    let open = record.array::<1>()?[0];
    let payload = if open > 1 || open == 1 && descriptor(&mut record, None).is_none() {
        Err(Issue::PhotoshopDescriptorUnsupported)
    } else if kind == b"liFD" {
        record
            .take(length)
            .filter(|data| !data.bytes.is_empty())
            .ok_or(Issue::PhotoshopLinkedObjectInvalid)
    } else {
        Ok(record)
    };
    Some((kind, id, payload))
}

fn locator_class(path: &[u8]) -> &'static str {
    let prefix: String = path
        .chunks_exact(2)
        .take(16)
        .map(|pair| {
            let code = u16::from_be_bytes([pair[0], pair[1]]);
            char::from_u32(u32::from(code))
                .unwrap_or('\u{fffd}')
                .to_ascii_lowercase()
        })
        .collect();
    if prefix.starts_with("http://") || prefix.starts_with("https://") {
        "web"
    } else if prefix.starts_with("\\\\")
        || prefix.starts_with("smb://")
        || prefix.starts_with("file://") && !prefix.starts_with("file:///")
    {
        "network share"
    } else if prefix.starts_with('/')
        || prefix.starts_with("file:///")
        || prefix.as_bytes().get(1) == Some(&b':')
    {
        "local file"
    } else {
        "other locator"
    }
}

fn embedded_suffix(data: &[u8]) -> &'static str {
    match data {
        [b'8', b'B', b'P', b'S', 0, 2, ..] => "psb",
        [b'8', b'B', b'P', b'S', 0, 1, ..] => "psd",
        [0xff, 0xd8, 0xff, ..] => "jpg",
        [0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => "png",
        [b'%', b'P', b'D', b'F', b'-', ..] => "pdf",
        [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => "tiff",
        _ => "bin",
    }
}

fn smart_identifier(mut data: Input<'_>) -> Option<Vec<u8>> {
    if data.array::<4>()? != *b"soLD" || !matches!(data.number(false)?, 4 | 5) {
        return None;
    }
    let text = descriptor(&mut data, Some(b"Idnt"))??;
    if text.len() > 512 || text.len() % 2 != 0 {
        return None;
    }
    let mut id = Vec::new();
    for pair in text.chunks_exact(2) {
        if pair == [0, 0] {
            break;
        }
        if pair[0] != 0 || !pair[1].is_ascii_graphic() {
            return None;
        }
        id.push(pair[1]);
    }
    (!id.is_empty()).then_some(id)
}

fn descriptor<'a>(input: &mut Input<'a>, field: Option<&[u8]>) -> Option<Option<&'a [u8]>> {
    if input.number(false)? != 16 {
        return None;
    }
    descriptor_body(input, field, 0, &mut 1024)
}

fn descriptor_body<'a>(
    input: &mut Input<'a>,
    field: Option<&[u8]>,
    depth: usize,
    budget: &mut usize,
) -> Option<Option<&'a [u8]>> {
    input.unicode()?;
    input.class_id()?;
    let count = input.number(false)?;
    if count > *budget || depth > 8 {
        return None;
    }
    let mut result = None;
    for _ in 0..count {
        let id = input.class_id()?;
        let kind = input.array::<4>()?;
        if field == Some(id) {
            if kind != *b"TEXT" || result.is_some() {
                return None;
            }
            *budget = budget.checked_sub(1)?;
            result = Some(input.unicode()?);
        } else {
            descriptor_value(input, kind, depth + 1, budget)?;
        }
    }
    Some(result)
}

fn descriptor_value(
    input: &mut Input<'_>,
    kind: [u8; 4],
    depth: usize,
    budget: &mut usize,
) -> Option<()> {
    if depth > 8 {
        return None;
    }
    *budget = budget.checked_sub(1)?;
    let fixed = match &kind {
        b"bool" => 1,
        b"long" => 4,
        b"doub" | b"comp" => 8,
        b"UntF" => 12,
        b"UnFl" => {
            input.take(4)?;
            input.number(false)?.checked_mul(8)?
        }
        b"TEXT" => {
            input.unicode()?;
            return Some(());
        }
        b"enum" => {
            input.class_id()?;
            input.class_id()?;
            return Some(());
        }
        b"type" | b"GlbC" | b"Clss" => {
            input.unicode()?;
            input.class_id()?;
            return Some(());
        }
        b"alis" | b"Pth " | b"tdta" => input.number(false)?,
        b"Objc" | b"GlbO" => return descriptor_body(input, None, depth, budget).map(|_| ()),
        b"ObAr" => {
            input.take(4)?;
            return descriptor_body(input, None, depth, budget).map(|_| ());
        }
        b"VlLs" => {
            let count = input.number(false)?;
            if count > *budget {
                return None;
            }
            for _ in 0..count {
                let item = input.array()?;
                descriptor_value(input, item, depth + 1, budget)?;
            }
            return Some(());
        }
        _ => return None,
    };
    input.take(fixed).map(|_| ())
}
