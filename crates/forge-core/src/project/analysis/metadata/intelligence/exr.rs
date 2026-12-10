mod chunks;

use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
    time::Instant,
};

use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
use serde_json::{Value, json};

use super::{
    Intelligence, MAX_ARTIFACTS, MAX_BLOCKS, MAX_MEMBER, Relationship, Status, StructureResource,
    containers::Members, issues::StructureIssue as Issue, structures::le,
};

pub(in crate::project::analysis::metadata) const SIGNATURE: &[u8; 4] = b"\x76\x2f\x31\x01";
pub(in crate::project::analysis::metadata) const HEADERS: &str = "OpenEXR headers";
pub(in crate::project::analysis::metadata) const CHUNKS: &str = "OpenEXR chunk layout";
pub(in crate::project::analysis::metadata) const PREVIEWS: &str = "OpenEXR embedded previews";
pub(in crate::project::analysis::metadata) const RESOURCES: &str = "OpenEXR image resources";
const MAX_PARTS: usize = 32;
const MAX_VIEWS: usize = 32;
const MAX_CHANNELS: usize = 64;
const TILED: u32 = 0x200;
const LONG_NAMES: u32 = 0x400;
const NON_IMAGE: u32 = 0x800;
const MULTIPART: u32 = 0x1000;

pub(super) fn inspect<'data>(
    report: &mut Intelligence,
    file: &str,
    bytes: &'data [u8],
    remaining: usize,
    deadline: Instant,
) -> Members<'data> {
    let mut previews = Members::extracted(PREVIEWS);
    report.coverage(file, "OpenEXR pixel decoding", Status::Unsupported);
    let (version, parts, table_start) = match headers(report, file, bytes, deadline) {
        Ok(headers) => headers,
        Err(issue) => {
            coverage(report, file, HEADERS, Err(issue));
            report.coverage(file, CHUNKS, Status::Unavailable);
            report.coverage(file, RESOURCES, Status::Unavailable);
            previews.status = Status::Unavailable;
            return previews;
        }
    };
    coverage(report, file, HEADERS, Ok(()));
    let layout = chunks::inspect(report, file, bytes, version, &parts, table_start, deadline);
    coverage(report, file, CHUNKS, layout);
    let mut graph = Graph {
        report,
        file,
        views: BTreeMap::new(),
        remaining,
        deadline,
    };
    let result = graph.inventory(&parts, version & MULTIPART != 0, &mut previews);
    if result.is_err() && previews.status == Status::Complete {
        previews.status = Status::Partial;
    }
    coverage(graph.report, file, RESOURCES, result);
    previews
}

fn coverage(report: &mut Intelligence, file: &str, name: &str, result: Result<(), Issue>) {
    report.coverage(
        file,
        name,
        result.map_or_else(Issue::status, |()| Status::Complete),
    );
    if let Err(issue) = result {
        report.structure_issue(file, name, issue);
    }
}

struct Attribute<'a> {
    kind: &'a [u8],
    value: &'a [u8],
    range: Range<usize>,
}

struct Channel<'a> {
    name: &'a str,
    sample_type: &'static str,
    linear: bool,
    sampling: [i32; 2],
    range: Range<usize>,
}

impl Channel<'_> {
    fn observation(&self) -> Value {
        json!({"name": self.name, "sampleType": self.sample_type, "linear": self.linear, "sampling": self.sampling})
    }
}

struct Part<'a> {
    range: Range<usize>,
    attributes: BTreeMap<&'a [u8], Attribute<'a>>,
    channels: Vec<Channel<'a>>,
}

impl<'a> Part<'a> {
    fn attribute(&self, name: &[u8]) -> Option<&Attribute<'a>> {
        self.attributes.get(name)
    }

    fn value(&self, name: &[u8], kind: &[u8]) -> Result<Option<&'a [u8]>, Issue> {
        self.attribute(name)
            .map(|item| {
                (item.kind == kind)
                    .then_some(item.value)
                    .ok_or(Issue::ExrHeaderInvalid)
            })
            .transpose()
    }

    fn name(&self, name: &[u8]) -> Result<Option<&'a str>, Issue> {
        self.value(name, b"string")?.map(read_name).transpose()
    }
}

fn headers<'a>(
    report: &mut Intelligence,
    file: &str,
    bytes: &'a [u8],
    deadline: Instant,
) -> Result<(u32, Vec<Part<'a>>, usize), Issue> {
    let version = le(bytes, 4)
        .map(u32::from_le_bytes)
        .ok_or(Issue::ExrHeaderInvalid)?;
    let multipart = version & MULTIPART != 0;
    report.fact(file, "OpenEXR", "Version", json!(version & 0xff));
    report.fact(file, "OpenEXR", "Multipart", json!(multipart));
    report.fact(
        file,
        "OpenEXR",
        "Deep or non-image",
        json!(version & NON_IMAGE != 0),
    );
    if version & 0xff != 2 || version & !(0xff | TILED | LONG_NAMES | NON_IMAGE | MULTIPART) != 0 {
        return Err(Issue::ExrProfileUnsupported);
    }

    let name_limit = if version & LONG_NAMES != 0 { 255 } else { 31 };
    let mut offset = 8;
    let mut parts = Vec::new();
    let mut used_names = BTreeSet::new();
    loop {
        if parts.len() == MAX_PARTS {
            return Err(Issue::ExrInventoryLimit);
        }
        let part_number = parts.len() + 1;
        let start = offset;
        let mut part = Part {
            range: start..start,
            attributes: BTreeMap::new(),
            channels: Vec::new(),
        };
        loop {
            if Instant::now() >= deadline {
                return Err(Issue::InspectionTimeout);
            }
            let start = offset;
            let name = c_string(bytes, &mut offset, name_limit).ok_or(Issue::ExrHeaderInvalid)?;
            if name.is_empty() {
                break;
            }
            let kind = c_string(bytes, &mut offset, name_limit)
                .filter(|kind| !kind.is_empty())
                .ok_or(Issue::ExrHeaderInvalid)?;
            let length = le(bytes, offset)
                .map(i32::from_le_bytes)
                .and_then(|length| usize::try_from(length).ok())
                .ok_or(Issue::ExrHeaderInvalid)?;
            offset += 4;
            let value_start = offset;
            let value = bytes
                .get(offset..offset + length)
                .ok_or(Issue::ExrHeaderInvalid)?;
            offset += length;
            let label = format!("Part {part_number} · {}", String::from_utf8_lossy(name));
            if !report.block(file, &label, start, offset - start) {
                return Err(Issue::StructureBlockLimit);
            }
            if part
                .attributes
                .insert(
                    name,
                    Attribute {
                        kind,
                        value,
                        range: value_start..offset,
                    },
                )
                .is_some()
            {
                return Err(Issue::ExrHeaderInvalid);
            }
            let observation = if name == b"channels" {
                if kind != b"chlist" {
                    return Err(Issue::ExrChannelListInvalid);
                }
                part.channels = channels(value, value_start, name_limit)?;
                json!(
                    part.channels
                        .iter()
                        .map(Channel::observation)
                        .collect::<Vec<_>>()
                )
            } else {
                attribute_value(kind, value)
            };
            report.fact(file, "OpenEXR", &label, observation);
        }
        if part.channels.is_empty() {
            return Err(Issue::ExrChannelListInvalid);
        }
        if multipart && !used_names.insert(part.name(b"name")?.ok_or(Issue::ExrHeaderInvalid)?) {
            return Err(Issue::ExrHeaderInvalid);
        }
        part.range.end = offset;
        parts.push(part);
        if !multipart {
            break;
        }
        if *bytes.get(offset).ok_or(Issue::ExrHeaderInvalid)? == 0 {
            offset += 1;
            break;
        }
    }
    report.fact(file, "OpenEXR", "Parts", json!(parts.len()));
    Ok((version, parts, offset))
}

fn c_string<'a>(bytes: &'a [u8], offset: &mut usize, limit: usize) -> Option<&'a [u8]> {
    let data = bytes.get(*offset..)?;
    let end = data.iter().take(limit + 1).position(|&byte| byte == 0)?;
    *offset += end + 1;
    Some(&data[..end])
}

fn channels(bytes: &[u8], origin: usize, name_limit: usize) -> Result<Vec<Channel<'_>>, Issue> {
    let mut offset = 0;
    let mut channels = Vec::new();
    let mut names = BTreeSet::new();
    loop {
        let start = offset;
        let name = c_string(bytes, &mut offset, name_limit).ok_or(Issue::ExrChannelListInvalid)?;
        if name.is_empty() {
            return (offset == bytes.len() && !channels.is_empty())
                .then_some(channels)
                .ok_or(Issue::ExrChannelListInvalid);
        }
        if channels.len() == MAX_CHANNELS {
            return Err(Issue::ExrInventoryLimit);
        }
        let name = std::str::from_utf8(name).map_err(|_| Issue::ExrChannelListInvalid)?;
        let values = bytes
            .get(offset..offset + 16)
            .ok_or(Issue::ExrChannelListInvalid)?;
        let sample_type = match u32::from_le_bytes(le(values, 0).expect("channel sample type")) {
            0 => "UINT",
            1 => "HALF",
            2 => "FLOAT",
            _ => return Err(Issue::ExrChannelListInvalid),
        };
        let sampling =
            [8, 12].map(|index| i32::from_le_bytes(le(values, index).expect("channel sampling")));
        if !names.insert(name) || values[4] > 1 || sampling.iter().any(|&value| value <= 0) {
            return Err(Issue::ExrChannelListInvalid);
        }
        offset += 16;
        channels.push(Channel {
            name,
            sample_type,
            linear: values[4] == 1,
            sampling,
            range: origin + start..origin + offset,
        });
    }
}

fn attribute_value(kind: &[u8], value: &[u8]) -> Value {
    match (kind, value.len()) {
        (b"box2i", 16) => json!(
            [0, 4, 8, 12]
                .map(|offset| { i32::from_le_bytes(le(value, offset).expect("box coordinate")) })
        ),
        (b"int", 4) => json!(i32::from_le_bytes(le(value, 0).expect("int attribute"))),
        (b"float", 4) => json!(f32::from_le_bytes(le(value, 0).expect("float attribute"))),
        (b"double", 8) => json!(f64::from_le_bytes(le(value, 0).expect("double attribute"))),
        (b"string", length) if length <= 512 => json!(String::from_utf8_lossy(value)),
        _ => json!({"type": String::from_utf8_lossy(kind), "bytes": value.len()}),
    }
}

fn read_name(value: &[u8]) -> Result<&str, Issue> {
    if value.is_empty() || value.contains(&0) {
        return Err(Issue::ExrHeaderInvalid);
    }
    if value.len() > 512 {
        return Err(Issue::ExrInventoryLimit);
    }
    std::str::from_utf8(value).map_err(|_| Issue::ExrHeaderInvalid)
}

fn multi_view(mut value: &[u8]) -> Result<Vec<&str>, Issue> {
    let mut names = Vec::new();
    while !value.is_empty() {
        if names.len() == MAX_VIEWS {
            return Err(Issue::ExrInventoryLimit);
        }
        let size = le(value, 0)
            .map(u32::from_le_bytes)
            .ok_or(Issue::ExrHeaderInvalid)? as usize;
        let name = value.get(4..4 + size).ok_or(Issue::ExrHeaderInvalid)?;
        let name = read_name(name)?;
        if name.contains(['.', ' ']) || names.contains(&name) {
            return Err(Issue::ExrHeaderInvalid);
        }
        names.push(name);
        value = &value[4 + size..];
    }
    Ok(names)
}

struct Graph<'a, 'data> {
    report: &'a mut Intelligence,
    file: &'a str,
    views: BTreeMap<&'data str, String>,
    remaining: usize,
    deadline: Instant,
}

impl<'data> Graph<'_, 'data> {
    fn inventory(
        &mut self,
        parts: &[Part<'data>],
        multipart: bool,
        previews: &mut Members<'data>,
    ) -> Result<(), Issue> {
        for (index, part) in parts.iter().enumerate() {
            if Instant::now() >= self.deadline {
                return Err(Issue::InspectionTimeout);
            }
            let label = format!("Part {}", index + 1);
            let part_id =
                self.resource(self.file, &label, "OpenEXR part", Some(part.range.clone()))?;
            if let Some(name) = part.name(b"name")? {
                self.report.fact(&part_id, "OpenEXR", "Name", json!(name));
            }
            let declared_views = part
                .value(b"multiView", b"stringvector")?
                .map(multi_view)
                .transpose()?
                .unwrap_or_default();
            for name in &declared_views {
                let id = self.view(name)?;
                self.reference(&part_id, &id, "Declared view");
            }
            let part_view = part
                .name(b"view")?
                .map(|name| self.view(name))
                .transpose()?;
            if let Some(ref id) = part_view {
                self.reference(&part_id, id, "Part view");
            }
            if let Some(preview) = part.attribute(b"preview") {
                let result = self.preview(&part_id, index + 1, preview, previews);
                if let Err(issue) = result {
                    self.report.structure_issue(&part_id, PREVIEWS, issue);
                    previews.status =
                        if previews.entries.is_empty() && previews.status == Status::Complete {
                            issue.status()
                        } else {
                            Status::Partial
                        };
                }
            }

            let mut layers = BTreeMap::new();
            for (index, channel) in part.channels.iter().enumerate() {
                let (layer, channel_view) = channel_group(
                    channel.name,
                    if multipart || part_view.is_some() {
                        &[]
                    } else {
                        &declared_views
                    },
                );
                let parent = match layer {
                    Some(layer) => self.layer(&part_id, layer, &mut layers)?,
                    None => part_id.clone(),
                };
                let id = self.resource(
                    &parent,
                    &format!("Channel {}", index + 1),
                    "OpenEXR channel",
                    Some(channel.range.clone()),
                )?;
                self.report
                    .fact(&id, "OpenEXR", "Channel", channel.observation());
                if let Some(view) = channel_view
                    .and_then(|name| self.views.get(name))
                    .or(part_view.as_ref())
                {
                    let view = view.clone();
                    self.reference(&id, &view, "Channel view");
                }
            }
        }
        Ok(())
    }

    fn layer(
        &mut self,
        part: &str,
        layer: &'data str,
        layers: &mut BTreeMap<&'data str, String>,
    ) -> Result<String, Issue> {
        if let Some(id) = layers.get(layer) {
            return Ok(id.clone());
        }
        let id = self.resource(
            part,
            &format!("Layer {}", layers.len() + 1),
            "OpenEXR layer",
            None,
        )?;
        self.report
            .fact(&id, "OpenEXR", "Channel layer", json!(layer));
        layers.insert(layer, id.clone());
        Ok(id)
    }

    fn view(&mut self, name: &'data str) -> Result<String, Issue> {
        if let Some(id) = self.views.get(name) {
            return Ok(id.clone());
        }
        if self.views.len() == MAX_VIEWS {
            return Err(Issue::ExrInventoryLimit);
        }
        let id = self.resource(
            self.file,
            &format!("View {}", self.views.len() + 1),
            "OpenEXR view",
            None,
        )?;
        self.report.fact(&id, "OpenEXR", "View name", json!(name));
        self.views.insert(name, id.clone());
        Ok(id)
    }

    fn preview(
        &mut self,
        parent: &str,
        number: usize,
        attr: &Attribute<'data>,
        members: &mut Members<'data>,
    ) -> Result<(), Issue> {
        let id = self.resource(
            parent,
            "Embedded preview",
            "OpenEXR preview",
            Some(attr.range.clone()),
        )?;
        let Some((width, height, pixels)) = preview_rgba(attr) else {
            return Err(Issue::ExrPreviewInvalid);
        };
        self.report
            .fact(&id, "OpenEXR", "Preview dimensions", json!([width, height]));
        if pixels.len() > MAX_MEMBER {
            return Err(Issue::MemberByteLimit);
        }
        if pixels.len() > self.remaining {
            return Err(Issue::TotalExpandedByteLimit);
        }
        if self.report.artifacts.len() + members.entries.len() >= MAX_ARTIFACTS {
            return Err(Issue::ArtifactCountLimit);
        }
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(pixels, width, height, ExtendedColorType::Rgba8)
            .map_err(|_| Issue::ExrPreviewEncodingFailed)?;
        if png.len() > MAX_MEMBER {
            return Err(Issue::DecodedOutputLimit);
        }
        if png.len() > self.remaining {
            return Err(Issue::TotalExpandedByteLimit);
        }
        if Instant::now() >= self.deadline {
            return Err(Issue::InspectionTimeout);
        }
        self.remaining -= png.len();
        self.report.metric(
            &id,
            "OpenEXR",
            "Stored RGBA SHA-256",
            json!(super::super::digest(pixels)),
        );
        members.references.insert(members.entries.len(), vec![id]);
        members.add_extracted(&format!("exr-part-{number}-preview.png"), Ok(png));
        if members.status != Status::Complete {
            members.status = Status::Partial;
        }
        Ok(())
    }

    fn resource(
        &mut self,
        parent: &str,
        name: &str,
        kind: &str,
        range: Option<Range<usize>>,
    ) -> Result<String, Issue> {
        if self.report.resources.len() >= MAX_BLOCKS {
            return Err(Issue::ExrInventoryLimit);
        }
        let id = format!("{}:exr:{}", self.file, self.report.resources.len());
        let (offset, bytes) = range.map_or((0, 0), |range| (range.start, range.len()));
        self.report.resources.push(StructureResource {
            id: id.clone(),
            name: name.into(),
            kind: kind.into(),
            offset,
            bytes,
            visible: None,
        });
        self.report.relationships.push(Relationship {
            from: parent.into(),
            to: id.clone(),
            kind: "contains".into(),
            role: None,
        });
        Ok(id)
    }

    fn reference(&mut self, from: &str, to: &str, role: &str) {
        self.report.relationships.push(Relationship {
            from: from.into(),
            to: to.into(),
            kind: "references".into(),
            role: Some(role.into()),
        });
    }
}

fn channel_group<'a>(channel: &'a str, views: &[&'a str]) -> (Option<&'a str>, Option<&'a str>) {
    let Some((layer, _)) = channel.rsplit_once('.') else {
        return (None, views.first().copied());
    };
    let (parent, suffix) = layer
        .rsplit_once('.')
        .map_or((None, layer), |(parent, suffix)| (Some(parent), suffix));
    if views.contains(&suffix) {
        (parent, Some(suffix))
    } else {
        (Some(layer), None)
    }
}

fn preview_rgba<'a>(attribute: &Attribute<'a>) -> Option<(u32, u32, &'a [u8])> {
    if attribute.kind != b"preview" {
        return None;
    }
    let value = attribute.value;
    let width = u32::from_le_bytes(le(value, 0)?);
    let height = u32::from_le_bytes(le(value, 4)?);
    let pixels = value.get(8..)?;
    let expected = u64::from(width)
        .checked_mul(u64::from(height))?
        .checked_mul(4)?;
    (width != 0 && height != 0 && expected == pixels.len() as u64)
        .then_some((width, height, pixels))
}
