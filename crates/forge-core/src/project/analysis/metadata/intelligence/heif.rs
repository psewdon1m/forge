use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
    time::Instant,
};

use serde_json::json;

use super::{
    Intelligence, MAX_BLOCKS, Relationship, Status, StructureIssue as Issue, StructureResource,
    containers::Members,
    structures::{BmffBox, bmff_box},
};

const ANALYZER: &str = "HEIF item inventory";
const ITEMS: usize = 96;
const LINKS: usize = 512;
const EXTENTS: usize = 256;
type Read<T> = Result<T, Issue>;

pub(in crate::project::analysis::metadata) fn recognized(bytes: &[u8]) -> bool {
    let Some(file_type) = bmff_box(bytes, 0, bytes.len()).filter(|entry| entry.kind == *b"ftyp")
    else {
        return false;
    };
    let is_picture = |brand: &[u8]| {
        matches!(
            brand,
            b"avif"
                | b"avis"
                | b"heic"
                | b"heix"
                | b"hevc"
                | b"hevx"
                | b"heim"
                | b"heis"
                | b"hevm"
                | b"hevs"
                | b"mif1"
                | b"msf1"
                | b"mif2"
                | b"heif"
        )
    };
    file_type.data.get(..4).is_some_and(is_picture)
        || file_type
            .data
            .get(8..)
            .is_some_and(|brands| brands.chunks_exact(4).any(is_picture))
}

pub(super) fn inspect<'data>(
    report: &mut Intelligence,
    file: &str,
    bytes: &'data [u8],
    deadline: Instant,
) -> Members<'data> {
    let mut inventory = Inventory {
        report,
        file,
        bytes,
        deadline,
        members: Members::borrowed(ANALYZER),
    };
    if let Err(issue) = inventory.scan() {
        inventory.note(issue);
    }
    let mut status = Status::Complete;
    for candidate in [Status::Partial, Status::Malformed, Status::Limit] {
        if inventory
            .members
            .reasons
            .iter()
            .any(|issue| issue.status() == candidate)
        {
            status = candidate;
        }
    }
    inventory.members.status = status;
    inventory.members
}

struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (part, tail) = self.0.split_at_checked(count)?;
        self.0 = tail;
        Some(part)
    }

    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }

    fn uint(&mut self, width: usize) -> Option<u64> {
        let mut bytes = [0; 8];
        bytes
            .get_mut(8usize.checked_sub(width)?..)?
            .copy_from_slice(self.take(width)?);
        Some(u64::from_be_bytes(bytes))
    }

    fn id(&mut self, wide: bool) -> Option<u32> {
        if wide {
            self.array().map(u32::from_be_bytes)
        } else {
            self.array().map(u16::from_be_bytes).map(u32::from)
        }
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        let end = self.0.iter().position(|byte| *byte == 0)?;
        Some(&self.take(end + 1)?[..end])
    }

    fn done(self) -> Option<()> {
        self.0.is_empty().then_some(())
    }
}

fn full(data: &[u8]) -> Option<(u8, u32, Cursor<'_>)> {
    let mut cursor = Cursor(data);
    let [version, a, b, c] = cursor.array()?;
    Some((version, u32::from_be_bytes([0, a, b, c]), cursor))
}

fn boxes(source: &[u8], start: usize, end: usize, issue: Issue) -> Read<Vec<BmffBox<'_>>> {
    let mut children = Vec::new();
    let mut offset = start;
    while offset < end {
        if children.len() == MAX_BLOCKS {
            return Err(Issue::HeifInventoryLimit);
        }
        let item = bmff_box(source, offset, end).ok_or(issue)?;
        offset = item.end;
        children.push(item);
    }
    Ok(children)
}

fn unique<'data>(
    entries: &[BmffBox<'data>],
    kind: [u8; 4],
    issue: Issue,
) -> Read<Option<BmffBox<'data>>> {
    let mut matches = entries.iter().copied().filter(|entry| entry.kind == kind);
    let result = matches.next();
    if matches.next().is_some() {
        Err(issue)
    } else {
        Ok(result)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Auxiliary {
    Alpha,
    Depth,
    Gain,
    Other,
}

impl Auxiliary {
    fn label(self) -> &'static str {
        match self {
            Self::Alpha => "Alpha channel",
            Self::Depth => "Depth map",
            Self::Gain => "Gain map",
            Self::Other => "Auxiliary image",
        }
    }
}

#[derive(Default)]
struct Properties {
    auxiliary: Option<Auxiliary>,
    dimensions: Option<[u32; 2]>,
    depths: Option<Vec<u8>>,
    entries: Vec<(&'static str, bool)>,
}

struct Item {
    entry: Range<usize>,
    kind: [u8; 4],
    hidden: bool,
    protected: bool,
    xmp: bool,
    properties: Properties,
}

impl Item {
    fn label(&self) -> &'static str {
        match &self.kind {
            b"grid" => "Grid image",
            b"tmap" => "Tone-map image",
            b"Exif" => "EXIF item",
            b"mime" if self.xmp => "XMP item",
            b"mime" => "MIME item",
            b"uri " => "URI item",
            _ => self
                .properties
                .auxiliary
                .map_or(known_item_type(self.kind), Auxiliary::label),
        }
    }
}

fn items(source: &[u8], entry: BmffBox<'_>) -> Read<BTreeMap<u32, Item>> {
    let invalid = Issue::HeifItemTableInvalid;
    let (version, flags, mut cursor) = full(entry.data).ok_or(invalid)?;
    if version > 1 || flags != 0 {
        return Err(Issue::HeifItemProfileUnsupported);
    }
    let count = cursor.id(version == 1).ok_or(invalid)? as usize;
    if count > ITEMS {
        return Err(Issue::HeifInventoryLimit);
    }
    let offset = entry.end - cursor.0.len();
    let list = boxes(source, offset, entry.end, invalid)?;
    if count != list.len() || count == 0 {
        return Err(invalid);
    }
    let mut items = BTreeMap::new();
    for child in list {
        if child.kind != *b"infe" {
            return Err(invalid);
        }
        let (version, flags, mut body) = full(child.data).ok_or(invalid)?;
        if !matches!(version, 2 | 3) || flags & !1 != 0 {
            return Err(Issue::HeifItemProfileUnsupported);
        }
        let id = body.id(version == 3).ok_or(invalid)?;
        let protection = body.uint(2).ok_or(invalid)?;
        let kind = body.array().ok_or(invalid)?;
        body.string().ok_or(invalid)?;
        let xmp = if kind == *b"mime" {
            let content_type = body.string().ok_or(invalid)?;
            let encoding = if body.0.is_empty() {
                &[]
            } else {
                body.string().ok_or(invalid)?
            };
            content_type == b"application/rdf+xml" && encoding.is_empty()
        } else {
            false
        };
        let item = Item {
            entry: child.start..child.end,
            kind,
            hidden: flags & 1 != 0,
            protected: protection != 0,
            xmp,
            properties: Properties::default(),
        };
        if id == 0 || items.insert(id, item).is_some() {
            return Err(invalid);
        }
    }
    Ok(items)
}

fn property_label(code: [u8; 4]) -> &'static str {
    match &code {
        b"ispe" => "Dimensions",
        b"pixi" => "Pixel depth",
        b"auxC" => "Auxiliary type",
        b"av1C" => "AV1 configuration",
        b"hvcC" => "HEVC configuration",
        b"colr" => "Color information",
        b"irot" => "Rotation",
        b"imir" => "Mirror",
        b"pasp" => "Pixel aspect ratio",
        b"clap" => "Clean aperture",
        b"clli" => "Content light level",
        b"mdcv" => "Mastering display",
        b"lsel" => "Layer selection",
        b"a1lx" => "Layer sizes",
        b"a1op" => "Operating point",
        _ => "Other property",
    }
}

fn known_item_type(code: [u8; 4]) -> &'static str {
    match &code {
        b"av01" => "AV1 image",
        b"hvc1" | b"hev1" => "HEVC image",
        b"jpeg" => "JPEG image",
        b"grid" => "Grid image",
        b"tmap" => "Tone-map image",
        b"iden" => "Identity derived image",
        b"iovl" => "Overlay derived image",
        b"sato" => "Sample transform",
        b"Exif" => "EXIF",
        b"mime" => "MIME",
        b"uri " => "URI",
        _ => "Other item type",
    }
}

fn property_value(properties: &mut Properties, entry: BmffBox<'_>, essential: bool) -> Option<()> {
    properties
        .entries
        .push((property_label(entry.kind), essential));
    let block = || {
        let (version, flags, body) = full(entry.data)?;
        (version == 0 && flags == 0).then_some(body)
    };
    match &entry.kind {
        b"ispe" => {
            let mut body = block()?;
            let bounds = [body.id(true)?, body.id(true)?];
            body.done()?;
            if bounds.contains(&0) || properties.dimensions.replace(bounds).is_some() {
                return None;
            }
        }
        b"pixi" => {
            let mut body = block()?;
            let channels = usize::from(body.array::<1>()?[0]);
            let bits = body.take(channels)?;
            body.done()?;
            if bits.is_empty()
                || bits.contains(&0)
                || properties.depths.replace(bits.to_vec()).is_some()
            {
                return None;
            }
        }
        b"auxC" => {
            let kind = match block()?.string()? {
                b"urn:mpeg:mpegB:cicp:systems:auxiliary:alpha" | b"urn:mpeg:hevc:2015:auxid:1" => {
                    Auxiliary::Alpha
                }
                b"urn:mpeg:mpegB:cicp:systems:auxiliary:depth"
                | b"urn:mpeg:hevc:2015:auxid:2"
                | b"urn:com:apple:photo:2020:aux:depth"
                | b"urn:com:apple:photo:2018:aux:disparity" => Auxiliary::Depth,
                b"urn:com:apple:photo:2020:aux:hdrgainmap" => Auxiliary::Gain,
                _ => Auxiliary::Other,
            };
            if properties.auxiliary.replace(kind).is_some() {
                return None;
            }
        }
        _ => {}
    }
    Some(())
}

fn properties(
    source: &[u8],
    container: BmffBox<'_>,
    items: &BTreeMap<u32, Item>,
) -> Read<BTreeMap<u32, Properties>> {
    let invalid = Issue::HeifItemPropertiesInvalid;
    let children = boxes(source, container.payload, container.end, invalid)?;
    let ipco = unique(&children, *b"ipco", invalid)?.ok_or(invalid)?;
    let definitions = boxes(source, ipco.payload, ipco.end, invalid)?;
    let mut output = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut total = 0;
    for entry in children.iter().filter(|child| child.kind == *b"ipma") {
        let (version, flags, mut cursor) = full(entry.data).ok_or(invalid)?;
        if version > 1 || flags & !1 != 0 {
            return Err(Issue::HeifItemProfileUnsupported);
        }
        let count = cursor.id(true).ok_or(invalid)? as usize;
        if count > ITEMS {
            return Err(Issue::HeifInventoryLimit);
        }
        for _ in 0..count {
            let id = cursor.id(version == 1).ok_or(invalid)?;
            if !items.contains_key(&id) {
                return Err(invalid);
            }
            let count = usize::from(cursor.array::<1>().ok_or(invalid)?[0]);
            total += count;
            if total > LINKS {
                return Err(Issue::HeifInventoryLimit);
            }
            let (width, mask) = if flags & 1 == 1 {
                (2, 0x8000)
            } else {
                (1, 0x80)
            };
            let properties = output.entry(id).or_default();
            for _ in 0..count {
                let association = cursor.uint(width).ok_or(invalid)?;
                let index = (association & (mask - 1)) as usize;
                if index == 0 {
                    continue;
                }
                let property = *definitions.get(index - 1).ok_or(invalid)?;
                if !seen.insert((id, index)) {
                    return Err(invalid);
                }
                property_value(properties, property, association & mask != 0).ok_or(invalid)?;
            }
        }
        cursor.done().ok_or(invalid)?;
    }
    Ok(output)
}

struct Link {
    from: u32,
    kind: [u8; 4],
    targets: Vec<u32>,
}

fn references(source: &[u8], entry: BmffBox<'_>, items: &BTreeMap<u32, Item>) -> Read<Vec<Link>> {
    let invalid = Issue::HeifItemReferencesInvalid;
    let (version, flags, _) = full(entry.data).ok_or(invalid)?;
    if version > 1 || flags != 0 {
        return Err(Issue::HeifItemProfileUnsupported);
    }
    let children = boxes(source, entry.payload + 4, entry.end, invalid)?;
    let mut total = 0;
    let mut seen = BTreeSet::new();
    let mut links = Vec::new();
    for child in children {
        let mut cursor = Cursor(child.data);
        let from = cursor.id(version == 1).ok_or(invalid)?;
        let count = cursor.uint(2).ok_or(invalid)? as usize;
        total += count;
        if total > LINKS {
            return Err(Issue::HeifInventoryLimit);
        }
        if !items.contains_key(&from) || !seen.insert((from, child.kind)) || count == 0 {
            return Err(invalid);
        }
        let mut targets = Vec::with_capacity(count);
        let mut unique = BTreeSet::new();
        for _ in 0..count {
            let id = cursor.id(version == 1).ok_or(invalid)?;
            if !items.contains_key(&id)
                || !unique.insert(id)
                || (id == from && child.kind != *b"dimg")
            {
                return Err(invalid);
            }
            targets.push(id);
        }
        cursor.done().ok_or(invalid)?;
        links.push(Link {
            from,
            kind: child.kind,
            targets,
        });
    }
    Ok(links)
}

fn acyclic(links: &[Link], ids: impl Iterator<Item = u32>) -> bool {
    let mut indegree = BTreeMap::from_iter(ids.map(|id| (id, 0usize)));
    let arcs: BTreeMap<_, _> = links
        .iter()
        .filter(|link| link.kind == *b"dimg")
        .map(|link| (link.from, &link.targets))
        .collect();
    for id in arcs.values().flat_map(|ids| ids.iter()) {
        *indegree.get_mut(id).expect("already validated item") += 1;
    }
    let mut ready: Vec<_> = indegree
        .iter()
        .filter_map(|(&id, &count)| (count == 0).then_some(id))
        .collect();
    let mut finished = 0;
    while let Some(id) = ready.pop() {
        finished += 1;
        if let Some(targets) = arcs.get(&id) {
            for target in *targets {
                let degree = indegree.get_mut(target).expect("already validated item");
                *degree -= 1;
                if *degree == 0 {
                    ready.push(*target);
                }
            }
        }
    }
    finished == indegree.len()
}

type Location = Read<Vec<Range<usize>>>;

fn locations(
    entry: BmffBox<'_>,
    items: &BTreeMap<u32, Item>,
    mdat: &[Range<usize>],
    idat: Option<Range<usize>>,
) -> Read<BTreeMap<u32, Location>> {
    let invalid = Issue::HeifItemLocationInvalid;
    let (version, flags, mut cursor) = full(entry.data).ok_or(invalid)?;
    if version > 2 || flags != 0 {
        return Err(Issue::HeifItemProfileUnsupported);
    }
    let [a, b] = cursor.array().ok_or(invalid)?;
    let [off, len, base, index] = [a >> 4, a & 15, b >> 4, b & 15].map(usize::from);
    if [off, len, base, index].iter().any(|width| *width > 8) || version == 0 && index != 0 {
        return Err(Issue::HeifItemProfileUnsupported);
    }
    let count = cursor.id(version == 2).ok_or(invalid)? as usize;
    if count > ITEMS {
        return Err(Issue::HeifInventoryLimit);
    }
    let mut locations = BTreeMap::new();
    let mut total = 0;
    for _ in 0..count {
        let id = cursor.id(version == 2).ok_or(invalid)?;
        let method = if version > 0 {
            cursor.uint(2).ok_or(invalid)?
        } else {
            0
        };
        let external = cursor.uint(2).ok_or(invalid)? != 0;
        let base_offset = cursor.uint(base).ok_or(invalid)?;
        let count = cursor.uint(2).ok_or(invalid)? as usize;
        total += count;
        if total > EXTENTS {
            return Err(Issue::HeifInventoryLimit);
        }
        let mut storage = Ok(Vec::with_capacity(count));
        if external {
            storage = Err(Issue::HeifExternalResource);
        } else if method > 1 || len == 0 {
            storage = Err(Issue::HeifItemConstructionUnsupported);
        } else if method == 1 && idat.is_none() || count == 0 {
            storage = Err(invalid);
        }
        let (origin, containers) = if method == 1 {
            (
                idat.as_ref().map_or(0, |range| range.start as u64),
                idat.as_slice(),
            )
        } else {
            (0, mdat)
        };
        let base = origin.checked_add(base_offset);
        for _ in 0..count {
            cursor.uint(index).ok_or(invalid)?;
            let offset = cursor.uint(off).ok_or(invalid)?;
            let bytes = cursor.uint(len).ok_or(invalid)?;
            if let Ok(ranges) = &mut storage {
                let range = base
                    .and_then(|base| base.checked_add(offset))
                    .and_then(|start| usize::try_from(start).ok())
                    .zip(usize::try_from(bytes).ok())
                    .and_then(|(start, size)| Some(start..start.checked_add(size)?));
                match range {
                    Some(range)
                        if !range.is_empty()
                            && containers.iter().any(|limit| {
                                range.start >= limit.start && range.end <= limit.end
                            }) =>
                    {
                        ranges.push(range);
                    }
                    _ => {
                        storage = Err(invalid);
                    }
                }
            }
        }
        if !items.contains_key(&id) || locations.insert(id, storage).is_some() {
            return Err(invalid);
        }
    }
    cursor.done().ok_or(invalid)?;
    Ok(locations)
}

fn reference_role(link: &Link, item: &Item, position: usize) -> &'static str {
    match &link.kind {
        b"dimg" if item.kind == *b"grid" => "Grid tile",
        b"dimg" if item.kind == *b"tmap" && link.targets.len() == 2 => {
            if position == 0 {
                "Base image"
            } else {
                "Gain map"
            }
        }
        b"dimg" => "Derived image input",
        b"auxl" => item
            .properties
            .auxiliary
            .map_or("Auxiliary image", Auxiliary::label),
        b"thmb" => "Thumbnail",
        b"cdsc" => "Describes",
        b"prem" => "Premultiplied alpha",
        b"iloc" => "Item data source",
        _ => "Other item reference",
    }
}

fn grid(parts: &[&[u8]]) -> Option<[u32; 4]> {
    let header: Vec<_> = parts
        .iter()
        .flat_map(|part| part.iter().copied())
        .take(13)
        .collect();
    match header.as_slice() {
        [0, wide @ (0 | 1), rows, columns, dims @ ..]
            if dims.len() == if *wide == 0 { 4 } else { 8 } =>
        {
            let mut fields = Cursor(dims);
            let width = fields.id(*wide == 1)?;
            let height = fields.id(*wide == 1)?;
            (width > 0 && height > 0).then_some([
                u32::from(*rows) + 1,
                u32::from(*columns) + 1,
                width,
                height,
            ])
        }
        _ => None,
    }
}

struct Inventory<'report, 'data> {
    report: &'report mut Intelligence,
    file: &'report str,
    bytes: &'data [u8],
    deadline: Instant,
    members: Members<'data>,
}

impl Inventory<'_, '_> {
    fn note(&mut self, issue: Issue) {
        if !self.members.reasons.contains(&issue) {
            self.members.reasons.push(issue);
        }
    }

    fn scan(&mut self) -> Read<()> {
        let invalid = Issue::HeifItemTableInvalid;
        let entries = boxes(self.bytes, 0, self.bytes.len(), invalid)?;
        if entries.iter().any(|entry| entry.kind == *b"moov") {
            self.report
                .coverage(self.file, "HEIF sequence samples", Status::Unsupported);
        }
        let Some(meta) = unique(&entries, *b"meta", invalid)? else {
            return Err(Issue::HeifItemProfileUnsupported);
        };
        let (version, flags, _) = full(meta.data).ok_or(invalid)?;
        if version != 0 || flags != 0 {
            return Err(Issue::HeifItemProfileUnsupported);
        }
        let children = boxes(self.bytes, meta.payload + 4, meta.end, invalid)?;
        let meta_box = |kind| unique(&children, kind, invalid);
        let primary_entry = meta_box(*b"pitm")?.ok_or(invalid)?;
        let (version, flags, mut cursor) = full(primary_entry.data).ok_or(invalid)?;
        if version > 1 || flags != 0 {
            return Err(Issue::HeifItemProfileUnsupported);
        }
        let primary = cursor.id(version == 1).ok_or(invalid)?;
        cursor.done().ok_or(invalid)?;
        let mut items = items(self.bytes, meta_box(*b"iinf")?.ok_or(invalid)?)?;
        if !items.contains_key(&primary) {
            return Err(invalid);
        }
        let mdat: Vec<_> = entries
            .iter()
            .filter(|entry| entry.kind == *b"mdat")
            .map(|entry| entry.payload..entry.end)
            .collect();
        let idat = meta_box(*b"idat")?.map(|entry| entry.payload..entry.end);
        if let Some(entry) = meta_box(*b"iprp")? {
            match properties(self.bytes, entry, &items) {
                Ok(values) => {
                    for (id, properties) in values {
                        items
                            .get_mut(&id)
                            .expect("already validated item")
                            .properties = properties;
                    }
                }
                Err(issue) => self.note(issue),
            }
        }
        let location_map = meta_box(*b"iloc")?
            .ok_or(Issue::HeifItemLocationInvalid)
            .and_then(|entry| locations(entry, &items, &mdat, idat));
        let locations = match location_map {
            Ok(locations) => locations,
            Err(issue) => {
                self.note(issue);
                BTreeMap::new()
            }
        };
        let mut links = match meta_box(*b"iref")?
            .map(|entry| references(self.bytes, entry, &items))
            .transpose()
        {
            Ok(links) => links.unwrap_or_default(),
            Err(issue) => {
                self.note(issue);
                Vec::new()
            }
        };
        if !acyclic(&links, items.keys().copied()) {
            links.retain(|link| link.kind != *b"dimg");
            self.note(Issue::HeifDerivationCycle);
        }
        let mut node_ids = BTreeMap::new();
        let root = self.file;
        let container = self.node(
            root,
            "HEIF item table",
            "heifItems",
            meta.start..meta.end,
            None,
        )?;
        self.report
            .fact(&container, ANALYZER, "Primary item ID", json!(primary));
        for (&id, item) in &items {
            let label = if id == primary {
                "Primary image"
            } else {
                links
                    .iter()
                    .find(|link| link.from == id && link.kind == *b"thmb")
                    .map_or(item.label(), |_| "Thumbnail")
            };
            let node = self.node(
                &container,
                &format!("{label} ({id})"),
                "heifItem",
                item.entry.clone(),
                Some(!item.hidden),
            )?;
            self.item(&node, id, item, primary, locations.get(&id), &links);
            node_ids.insert(id, node);
        }
        for link in links {
            let from = &node_ids[&link.from];
            let item = &items[&link.from];
            for (position, id) in link.targets.iter().enumerate() {
                self.relate(
                    from,
                    &node_ids[id],
                    Some(reference_role(&link, item, position)),
                );
            }
            if link.kind == *b"auxl" && item.properties.auxiliary.is_none()
                || link.kind == *b"dimg" && item.kind == *b"tmap" && link.targets.len() != 2
            {
                self.note(Issue::HeifItemPropertiesInvalid);
            }
        }
        if let Some(groups) = meta_box(*b"grpl")?
            && let Err(issue) = self.groups(&container, groups, &node_ids)
        {
            self.note(issue);
        }
        Ok(())
    }

    fn item(
        &mut self,
        node: &str,
        id: u32,
        item: &Item,
        primary: u32,
        location: Option<&Location>,
        links: &[Link],
    ) {
        self.report.fact(node, ANALYZER, "Item ID", json!(id));
        self.report.fact(
            node,
            ANALYZER,
            "Declared item type",
            json!(known_item_type(item.kind)),
        );
        self.report
            .fact(node, ANALYZER, "Primary image", json!(id == primary));
        if let Some(auxiliary) = item.properties.auxiliary {
            self.report.fact(
                node,
                ANALYZER,
                "Declared auxiliary role",
                json!(auxiliary.label()),
            );
        }
        if let Some(dimensions) = item.properties.dimensions {
            self.report
                .fact(node, ANALYZER, "Declared dimensions", json!(dimensions));
        }
        if let Some(depths) = &item.properties.depths {
            self.report
                .fact(node, ANALYZER, "Declared pixel depths", json!(depths));
        }
        if !item.properties.entries.is_empty() {
            let properties: Vec<_> = item
                .properties
                .entries
                .iter()
                .map(|(label, essential)| json!({ "property": label, "essential": essential }))
                .collect();
            self.report
                .fact(node, ANALYZER, "Associated properties", json!(properties));
        }
        if item.protected {
            self.report
                .fact(node, ANALYZER, "Protected item", json!(true));
            self.note(Issue::HeifItemProtected);
            return;
        }
        if item.kind == *b"uri " {
            self.note(Issue::HeifExternalResource);
            self.report
                .fact(node, ANALYZER, "Storage", json!("External reference"));
            return;
        }
        let Some(location) = location else {
            self.note(Issue::HeifItemLocationInvalid);
            return;
        };
        let ranges = match location {
            Ok(ranges) => ranges,
            Err(issue) => {
                if *issue == Issue::HeifExternalResource {
                    self.report
                        .fact(node, ANALYZER, "Storage", json!("External reference"));
                }
                self.note(*issue);
                return;
            }
        };
        let parts: Vec<_> = ranges
            .iter()
            .map(|range| &self.bytes[range.clone()])
            .collect();
        self.report.fact(
            node,
            ANALYZER,
            "Local data ranges",
            json!(
                ranges
                    .iter()
                    .map(|range| json!({"offset": range.start, "bytes": range.len()}))
                    .collect::<Vec<_>>()
            ),
        );
        if item.kind == *b"grid" {
            let count = links
                .iter()
                .find(|link| link.kind == *b"dimg" && link.from == id)
                .map_or(0, |link| link.targets.len());
            if let Some([rows, columns, width, height]) = grid(&parts)
                && rows * columns == count as u32
            {
                self.report.fact(
                    node,
                    ANALYZER,
                    "Declared grid geometry",
                    json!({ "rows": rows, "columns": columns, "width": width, "height": height }),
                );
            } else {
                self.note(Issue::HeifItemReferencesInvalid);
            }
        }
        if id != primary {
            let extension = if item.xmp { "xmp" } else { "bin" };
            let index = self
                .members
                .add_borrowed_parts(format!("item-{id}.{extension}"), parts);
            self.members.references.insert(index, vec![node.into()]);
        }
    }

    fn groups(
        &mut self,
        parent: &str,
        entry: BmffBox<'_>,
        items: &BTreeMap<u32, String>,
    ) -> Read<()> {
        let invalid = Issue::HeifItemReferencesInvalid;
        let mut seen = BTreeSet::new();
        for group in boxes(self.bytes, entry.payload, entry.end, invalid)? {
            if group.kind != *b"altr" {
                self.note(Issue::HeifItemProfileUnsupported);
                continue;
            }
            let (version, flags, mut cursor) = full(group.data).ok_or(invalid)?;
            if version != 0 || flags != 0 {
                return Err(Issue::HeifItemProfileUnsupported);
            }
            let id = cursor.id(true).ok_or(invalid)?;
            let count = cursor.id(true).ok_or(invalid)? as usize;
            if count > ITEMS {
                return Err(Issue::HeifInventoryLimit);
            }
            if !seen.insert(id) {
                return Err(invalid);
            }
            let mut targets = Vec::with_capacity(count);
            let mut unique = BTreeSet::new();
            for _ in 0..count {
                let item = cursor.id(true).ok_or(invalid)?;
                if !unique.insert(item) {
                    return Err(invalid);
                }
                targets.push(item);
            }
            cursor.done().ok_or(invalid)?;
            let node = self.node(
                parent,
                &format!("Alternate group ({id})"),
                "heifAlternateGroup",
                group.start..group.end,
                None,
            )?;
            for id in targets {
                if let Some(item) = items.get(&id) {
                    self.relate(&node, item, Some("Alternate representation"));
                } else {
                    self.note(Issue::HeifItemProfileUnsupported);
                }
            }
        }
        Ok(())
    }

    fn node(
        &mut self,
        parent: &str,
        name: &str,
        kind: &str,
        range: Range<usize>,
        visible: Option<bool>,
    ) -> Read<String> {
        if Instant::now() >= self.deadline {
            return Err(Issue::InspectionTimeout);
        }
        if self.report.resources.len() >= MAX_BLOCKS {
            return Err(Issue::HeifInventoryLimit);
        }
        let id = format!("{}:heif:{kind}:{}", self.file, range.start);
        self.report.resources.push(StructureResource {
            id: id.clone(),
            name: name.into(),
            kind: kind.into(),
            offset: range.start,
            bytes: range.len(),
            visible,
        });
        self.relate(parent, &id, None);
        Ok(id)
    }

    fn relate(&mut self, from: &str, to: &str, role: Option<&str>) {
        self.report.relationships.push(Relationship {
            from: from.into(),
            to: to.into(),
            kind: if role.is_some() {
                "references"
            } else {
                "contains"
            }
            .into(),
            role: role.map(str::to_owned),
        });
    }
}
