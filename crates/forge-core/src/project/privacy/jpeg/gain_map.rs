use std::ops::Range;

use roxmltree::{Document, Node, ParsingOptions};

use super::{ISO_GAIN_MAP, MPF, scan};

const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const HDR: &str = "http://ns.adobe.com/hdr-gain-map/1.0/";
const CONTAINER: &str = "http://ns.google.com/photos/1.0/container/";
const ITEM: &str = "http://ns.google.com/photos/1.0/container/item/";
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

pub(in crate::project) struct GainMap<'a> {
    pub primary: &'a [u8],
    pub auxiliary: Range<usize>,
    pub iso: bool,
    pub xmp: bool,
}

#[derive(Default)]
struct Metadata<'a> {
    mpf: Option<(&'a [u8], usize)>,
    xmp: Option<&'a [u8]>,
    iso: Option<&'a [u8]>,
    has_frame: bool,
}

fn metadata(bytes: &[u8]) -> Option<(usize, Metadata<'_>)> {
    let mut metadata = Metadata::default();
    let end = scan(bytes, |marker| {
        let offset = marker.payload_offset();
        let data = marker.payload;
        match marker.code {
            0xc0..=0xc2 => {
                let [8, _, _, _, _, components @ (1 | 3), ..] = data else {
                    return None;
                };
                if !marker.before_scan
                    || metadata.has_frame
                    || data.len() != 6 + usize::from(*components) * 3
                    || data[1..3] == [0, 0]
                    || data[3..5] == [0, 0]
                {
                    return None;
                }
                metadata.has_frame = true;
            }
            0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => return None,
            0xe1 => {
                if let Some(xmp) = data.strip_prefix(XMP)
                    && (xmp.windows(HDR.len()).any(|uri| uri == HDR.as_bytes())
                        || xmp
                            .windows(CONTAINER.len())
                            .any(|uri| uri == CONTAINER.as_bytes()))
                    && (!marker.before_scan || metadata.xmp.replace(xmp).is_some())
                {
                    return None;
                }
            }
            0xe2 => {
                if let Some(mpf) = data.strip_prefix(MPF) {
                    if !marker.before_scan
                        || metadata.mpf.replace((mpf, offset + MPF.len())).is_some()
                    {
                        return None;
                    }
                } else if let Some(iso) = data.strip_prefix(ISO_GAIN_MAP)
                    && (!marker.before_scan || metadata.iso.replace(iso).is_some())
                {
                    return None;
                }
            }
            _ => {}
        }
        Some(())
    })?;
    metadata.has_frame.then_some((end, metadata))
}

fn index(data: &[u8], origin: usize, primary_end: usize) -> Option<Range<usize>> {
    let little = match data.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let u16_at = |bytes: &[u8], at| {
        let raw: [u8; 2] = bytes.get(at..)?.get(..2)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(raw)
        } else {
            u16::from_be_bytes(raw)
        })
    };
    let u32_at = |bytes: &[u8], at| {
        let raw: [u8; 4] = bytes.get(at..)?.get(..4)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        })
    };
    let directory = u32_at(data, 4)? as usize;
    let directory = data.get(directory..)?;
    // In this two-picture profile the MP index contains only the three required fields.
    if u16_at(directory, 0)? != 3 || u32_at(directory, 38)? != 0 {
        return None;
    }
    let mut entries = None;
    let mut version = false;
    let mut count = false;
    for field in directory.get(2..38)?.chunks_exact(12) {
        let key = (u16_at(field, 0)?, u16_at(field, 2)?, u32_at(field, 4)?);
        match key {
            (0xb000, 7, 4) if !version && &field[8..] == b"0100" => version = true,
            (0xb001, 4, 1) if !count && u32_at(field, 8)? == 2 => count = true,
            (0xb002, 7, 32) if entries.is_none() => entries = Some(u32_at(field, 8)? as usize),
            _ => return None,
        }
    }
    let entries_at = entries?;
    let ifd_end = u32_at(data, 4)? as usize + 42;
    let entries = data.get(entries_at..)?.get(..32)?;
    if !version
        || !count
        || entries_at < ifd_end
        || !matches!(u32_at(entries, 0)?, 0x030000 | 0x20030000)
        || u32_at(entries, 4)? as usize != primary_end
        || u32_at(entries, 8)? != 0
        || u32_at(entries, 12)? != 0
        || !matches!(u32_at(entries, 16)?, 0 | 0x050000)
        || u32_at(entries, 28)? != 0
    {
        return None;
    }
    let start = origin.checked_add(u32_at(entries, 24)? as usize)?;
    let end = start.checked_add(u32_at(entries, 20)? as usize)?;
    (start >= primary_end && end > start).then_some(start..end)
}

fn iso_forward(data: &[u8]) -> Option<()> {
    let (flags, values) = data.strip_prefix(&[0; 4])?.split_first()?;
    let channels = if flags & 0x80 == 0 { 1 } else { 3 };
    if flags & 0x37 != 0 || values.len() > 136 || !values.len().is_multiple_of(4) {
        return None;
    }
    let values: Vec<u32> = values
        .chunks_exact(4)
        .map(|field| u32::from_be_bytes(field.try_into().unwrap()))
        .collect();
    let common = flags & 8 != 0;
    let channel_values = if common {
        let [denominator, base, alternate, fields @ ..] = values.as_slice() else {
            return None;
        };
        if *denominator == 0 || *base != 0 || *alternate == 0 || fields.len() != 5 * channels {
            return None;
        }
        fields
    } else {
        let [
            base,
            base_denominator,
            alternate,
            alternate_denominator,
            fields @ ..,
        ] = values.as_slice()
        else {
            return None;
        };
        if *base != 0
            || *base_denominator == 0
            || *alternate == 0
            || *alternate_denominator == 0
            || fields.len() != 10 * channels
        {
            return None;
        }
        fields
    };
    if common {
        channel_values
            .chunks_exact(5)
            .all(|fields| fields[2] != 0 && (fields[0] as i32) <= (fields[1] as i32))
            .then_some(())
    } else {
        channel_values
            .chunks_exact(10)
            .all(|fields| {
                fields[4] != 0
                    && fields
                        .iter()
                        .skip(1)
                        .step_by(2)
                        .all(|&denominator| denominator != 0)
                    && i64::from(fields[0] as i32) * i64::from(fields[3])
                        <= i64::from(fields[2] as i32) * i64::from(fields[1])
            })
            .then_some(())
    }
}

fn xml(bytes: &[u8]) -> Option<Document<'_>> {
    Document::parse_with_options(
        std::str::from_utf8(bytes).ok()?,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 4096,
        },
    )
    .ok()
}

pub(in crate::project) fn declares_gain_map(app1: &[u8]) -> bool {
    let Some(payload) = app1.strip_prefix(XMP) else {
        return false;
    };
    if !payload.windows(HDR.len()).any(|uri| uri == HDR.as_bytes())
        && !payload
            .windows(CONTAINER.len())
            .any(|uri| uri == CONTAINER.as_bytes())
    {
        return false;
    }
    xml(payload).is_none_or(|doc| {
        doc.descendants().any(|node| {
            node.attribute((HDR, "Version")).is_some()
                || node.has_tag_name((HDR, "Version"))
                || node.has_tag_name((CONTAINER, "Item"))
                    && node.attribute((ITEM, "Semantic")) == Some("GainMap")
        })
    })
}

fn child<'a, 'i>(node: Node<'a, 'i>, ns: &str, name: &str) -> Option<Node<'a, 'i>> {
    let mut group = node
        .children()
        .filter(|child| child.has_tag_name((ns, name)));
    let value = group.next()?;
    group.next().is_none().then_some(value)
}

fn description<'a, 'i>(doc: &'a Document<'i>) -> Option<Node<'a, 'i>> {
    let mut nodes = doc.descendants().filter(|node| {
        node.has_tag_name((RDF, "Description")) && node.attribute((HDR, "Version")) == Some("1.0")
    });
    let node = nodes.next()?;
    nodes.next().is_none().then_some(node)
}

fn forward_xmp(desc: Node<'_, '_>) -> bool {
    desc.descendants().all(|node| {
        let flag = node.attribute((HDR, "BaseRenditionIsHDR")).or_else(|| {
            node.has_tag_name((HDR, "BaseRenditionIsHDR"))
                .then(|| node.text())
                .flatten()
        });
        flag.is_none_or(|flag| matches!(flag.trim(), "False" | "false" | "0"))
    })
}

fn finite(value: &str) -> bool {
    value.trim().parse::<f64>().is_ok_and(f64::is_finite)
}

fn xmp_map(desc: Node<'_, '_>) -> bool {
    let max_gain = if let Some(value) = desc.attribute((HDR, "GainMapMax")) {
        finite(value)
    } else {
        child(desc, HDR, "GainMapMax")
            .and_then(|gain| child(gain, RDF, "Seq"))
            .is_some_and(|seq| {
                let mut count = 0;
                seq.children().filter(Node::is_element).all(|channel| {
                    count += 1;
                    channel.has_tag_name((RDF, "li")) && channel.text().is_some_and(finite)
                }) && matches!(count, 1 | 3)
            })
    };
    max_gain && forward_xmp(desc)
}

#[derive(Default)]
struct Padding {
    before: usize,
    after: usize,
}

fn directory(desc: Node<'_, '_>, auxiliary_length: usize) -> Option<Padding> {
    if !desc
        .children()
        .any(|node| node.has_tag_name((CONTAINER, "Directory")))
    {
        return Some(Padding::default());
    }
    let seq = child(child(desc, CONTAINER, "Directory")?, RDF, "Seq")?;
    let nodes: Vec<_> = seq.children().filter(Node::is_element).collect();
    let [base, gain] = nodes.as_slice() else {
        return None;
    };
    let item = |node| {
        let item = child(node, CONTAINER, "Item")?;
        (item.attribute((ITEM, "Mime")) == Some("image/jpeg")
            && item.attribute((ITEM, "URI")).is_none())
        .then_some(item)
    };
    let base = item(*base)?;
    let gain = item(*gain)?;
    if base.attribute((ITEM, "Semantic")) != Some("Primary")
        || !matches!(base.attribute((ITEM, "Length")), None | Some("0"))
        || gain.attribute((ITEM, "Semantic")) != Some("GainMap")
        || gain.attribute((ITEM, "Length"))?.parse::<usize>().ok()? != auxiliary_length
    {
        return None;
    }
    Some(Padding {
        before: base
            .attribute((ITEM, "Padding"))
            .unwrap_or("0")
            .parse()
            .ok()?,
        after: gain
            .attribute((ITEM, "Padding"))
            .unwrap_or("0")
            .parse()
            .ok()?,
    })
}

pub(in crate::project) fn gain_map(bytes: &[u8]) -> Option<GainMap<'_>> {
    let (end, primary) = metadata(bytes)?;
    let (mpf, origin) = primary.mpf?;
    let auxiliary = index(mpf, origin, end)?;
    let secondary = bytes.get(auxiliary.clone())?;
    let (secondary_end, map) = metadata(secondary)?;
    if secondary_end != secondary.len() || map.mpf.is_some() {
        return None;
    }
    let iso = match (primary.iso, map.iso) {
        (None, None) => false,
        (Some([0, 0, 0, 0]), Some(data)) => {
            iso_forward(data)?;
            true
        }
        _ => return None,
    };
    let (xmp, padding) = match (primary.xmp, map.xmp) {
        (Some(base), Some(gain)) => {
            let base = xml(base)?;
            let gain = xml(gain)?;
            let base = description(&base)?;
            if !forward_xmp(base) || !xmp_map(description(&gain)?) {
                return None;
            }
            (true, directory(base, auxiliary.len())?)
        }
        (None, None) => (false, Padding::default()),
        _ => return None,
    };
    if !iso && !xmp
        || auxiliary.start - end != padding.before
        || bytes.len() - auxiliary.end != padding.after
        || !bytes[end..auxiliary.start]
            .iter()
            .chain(&bytes[auxiliary.end..])
            .all(|&byte| byte == 0)
    {
        return None;
    }
    Some(GainMap {
        primary: &bytes[..end],
        auxiliary,
        iso,
        xmp,
    })
}
