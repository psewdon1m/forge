mod avif;
mod grid;
mod hevc;
mod hlg;

use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

use image::RgbImage;

use super::{AssetFormat, Error, Result};

struct BoxData<'a> {
    kind: [u8; 4],
    data: &'a [u8],
    span: Range<usize>,
}

struct Item {
    kind: [u8; 4],
    hidden: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum YuvProfile {
    Sdr,
    Pq,
    Hlg,
}

impl YuvProfile {
    fn bit_depth(self) -> u8 {
        match self {
            Self::Sdr => 8,
            Self::Pq | Self::Hlg => 10,
        }
    }

    fn cicp(self) -> [u8; 3] {
        match self {
            Self::Sdr => [1, 13, 1],
            Self::Pq => [9, 16, 9],
            Self::Hlg => [9, 18, 9],
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Color {
    profile: YuvProfile,
    full_range: bool,
}

impl Color {
    fn from_nclx(value: &[u8]) -> Option<Self> {
        let [b'n', b'c', b'l', b'x', 0, p, 0, t, 0, m, range @ (0 | 0x80)] = value else {
            return None;
        };
        [YuvProfile::Sdr, YuvProfile::Pq, YuvProfile::Hlg]
            .into_iter()
            .find(|profile| profile.cicp() == [*p, *t, *m])
            .map(|profile| Self {
                profile,
                full_range: *range == 0x80,
            })
    }
}

#[derive(Default, Clone, Copy)]
struct StaticHdr {
    content_light: bool,
    mastering_display: bool,
}

impl StaticHdr {
    fn include(&mut self, property: &BoxData<'_>, essential: bool) -> Result<()> {
        match (&property.kind, property.data.len(), essential) {
            (b"clli", 4, false) => self.content_light = true,
            (b"mdcv", 24, false) => self.mastering_display = true,
            _ => return Err(unsupported()),
        }
        Ok(())
    }

    fn present(self) -> bool {
        self.content_light || self.mastering_display
    }
}

fn pixel_depth(data: &[u8]) -> Result<u8> {
    match full_box(data)? {
        [3, eighth @ (8 | 10), g, b] if eighth == g && g == b => Ok(*eighth),
        _ => Err(unsupported()),
    }
}

fn decoder_pixel_budget((width, height): (u32, u32)) -> u32 {
    // Allow codec buffer alignment without changing the verified visible canvas limit.
    width.next_multiple_of(64) * height.next_multiple_of(64)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ChromaPosition {
    Unspecified,
    Left,
    TopLeft,
    Center,
}

impl ChromaPosition {
    fn for_av1(value: u8) -> Result<Self> {
        match value {
            0 => Ok(Self::Unspecified),
            1 => Ok(Self::Left),
            2 => Ok(Self::TopLeft),
            _ => Err(unsupported()),
        }
    }

    fn scale_options(self) -> &'static str {
        match self {
            Self::Unspecified => "",
            Self::Left => ":in_h_chr_pos=0:in_v_chr_pos=128",
            Self::TopLeft => ":in_h_chr_pos=0:in_v_chr_pos=0",
            Self::Center => ":in_h_chr_pos=128:in_v_chr_pos=128",
        }
    }

    fn zscale_input(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::TopLeft => "topleft",
            Self::Center | Self::Unspecified => "center",
        }
    }
}

enum Picture<'a> {
    LegacySingle((u32, u32)),
    Reconstructed(grid::Layout<'a>),
}

pub(in crate::project) enum RenderProfile {
    Legacy,
    Grid,
    PqToSdr,
    HlgToSdr,
}

impl RenderProfile {
    pub(in crate::project) fn hdr_transfer(&self) -> Option<&'static str> {
        match self {
            Self::PqToSdr => Some("PQ"),
            Self::HlgToSdr => Some("HLG"),
            Self::Legacy | Self::Grid => None,
        }
    }
}

pub(in crate::project) struct PictureInfo {
    pub width: u32,
    pub height: u32,
    pub grid: Option<(usize, usize, usize)>,
    pub coded_bit_depth: u8,
    pub declared_color: Option<(&'static str, bool)>,
    pub content_light: bool,
    pub mastering_display: bool,
}

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "The file is outside the verified HEIF image profiles",
    )
}

fn take<const N: usize>(input: &mut &[u8]) -> Result<[u8; N]> {
    let (head, tail) = input.split_at_checked(N).ok_or_else(unsupported)?;
    *input = tail;
    Ok(head.try_into().unwrap())
}

fn uint(input: &mut &[u8], size: usize) -> Result<u64> {
    let (bytes, tail) = input.split_at_checked(size).ok_or_else(unsupported)?;
    *input = tail;
    Ok(bytes
        .iter()
        .fold(0_u64, |value, &byte| value << 8 | u64::from(byte)))
}

fn boxes(mut bytes: &[u8]) -> Result<Vec<BoxData<'_>>> {
    let mut result = Vec::new();
    let mut offset = 0;
    while !bytes.is_empty() {
        if result.len() >= 256 {
            return Err(Error::Limit);
        }
        let size = u32::from_be_bytes(take(&mut bytes)?);
        let kind = take(&mut bytes)?;
        let (head, payload) = match size {
            0 => (8, bytes.len()),
            1 => (
                16,
                usize::try_from(u64::from_be_bytes(take(&mut bytes)?))
                    .ok()
                    .and_then(|length| length.checked_sub(16))
                    .ok_or_else(unsupported)?,
            ),
            size => (8, (size as usize).checked_sub(8).ok_or_else(unsupported)?),
        };
        let (data, tail) = bytes.split_at_checked(payload).ok_or_else(unsupported)?;
        let end = offset + head + payload;
        result.push(BoxData {
            kind,
            data,
            span: offset + head..end,
        });
        bytes = tail;
        offset = end;
    }
    Ok(result)
}

fn only<'a>(boxes: &[BoxData<'a>], kind: [u8; 4]) -> Result<&'a [u8]> {
    let mut matches = boxes
        .iter()
        .filter(|item| item.kind == kind)
        .map(|item| item.data);
    let value = matches.next().ok_or_else(unsupported)?;
    if matches.next().is_some() {
        return Err(unsupported());
    }
    Ok(value)
}

fn full_box(bytes: &[u8]) -> Result<&[u8]> {
    bytes.strip_prefix(&[0; 4]).ok_or_else(unsupported)
}

fn items(data: &[u8]) -> Result<BTreeMap<u16, Item>> {
    let mut data = full_box(data)?;
    let count = usize::from(u16::from_be_bytes(take(&mut data)?));
    let entries = boxes(data)?;
    if count > 96 {
        return Err(Error::Limit);
    }
    if entries.len() != count || count == 0 {
        return Err(unsupported());
    }
    let mut ids = BTreeMap::new();
    for entry in entries {
        let mut data = entry.data;
        let [version, flags1, flags2, flags3] = take(&mut data)?;
        let id = u16::from_be_bytes(take(&mut data)?);
        let protection = u16::from_be_bytes(take(&mut data)?);
        let kind = take(&mut data)?;
        if entry.kind != *b"infe"
            || version != 2
            || flags1 != 0
            || flags2 != 0
            || flags3 > 1
            || protection != 0
            || id == 0
            || ids
                .insert(
                    id,
                    Item {
                        kind,
                        hidden: flags3 == 1,
                    },
                )
                .is_some()
            || !data.contains(&0)
        {
            return Err(unsupported());
        }
    }
    Ok(ids)
}

fn references(data: Option<&[u8]>, primary: u16, ids: &BTreeMap<u16, Item>) -> Result<()> {
    let mut related = BTreeSet::new();
    if let Some(data) = data {
        for item in boxes(full_box(data)?)? {
            let mut entry = item.data;
            let from = u16::from_be_bytes(take(&mut entry)?);
            let count = u16::from_be_bytes(take(&mut entry)?);
            let to = u16::from_be_bytes(take(&mut entry)?);
            if item.kind != *b"cdsc"
                || to != primary
                || count != 1
                || from == primary
                || !ids.contains_key(&from)
                || !related.insert(from)
                || !entry.is_empty()
            {
                return Err(unsupported());
            }
        }
    }
    if related.len() + 1 != ids.len() {
        return Err(unsupported());
    }
    Ok(())
}

fn locations<'a>(
    source: &'a [u8],
    data: &[u8],
    ids: &BTreeMap<u16, Item>,
    media: &[Range<usize>],
) -> Result<Option<&'a [u8]>> {
    let mut data = full_box(data)?;
    let [widths, base] = take(&mut data)?;
    let [offset, length, base_offset] = [widths >> 4, widths & 15, base >> 4].map(usize::from);
    if base & 15 != 0
        || ![offset, length, base_offset]
            .iter()
            .all(|size| matches!(size, 0 | 4 | 8))
    {
        return Err(unsupported());
    }
    let count = usize::from(u16::from_be_bytes(take(&mut data)?));
    if count != ids.len() {
        return Err(unsupported());
    }
    let mut seen = BTreeSet::new();
    let mut single_av1 = None;
    for _ in 0..count {
        let id = u16::from_be_bytes(take(&mut data)?);
        let reference = u16::from_be_bytes(take(&mut data)?);
        let base = uint(&mut data, base_offset)?;
        let extent_count = u16::from_be_bytes(take(&mut data)?);
        let kind = &ids.get(&id).ok_or_else(unsupported)?.kind;
        if reference != 0 || !seen.insert(id) || !(1..=16).contains(&extent_count) {
            return Err(unsupported());
        }
        let mut exif = Vec::new();
        for _ in 0..extent_count {
            let start = base
                .checked_add(uint(&mut data, offset)?)
                .ok_or_else(unsupported)?;
            let bytes = uint(&mut data, length)?;
            let end = start.checked_add(bytes).ok_or_else(unsupported)?;
            if bytes == 0
                || !media
                    .iter()
                    .any(|range| start >= range.start as u64 && end <= range.end as u64)
            {
                return Err(unsupported());
            }
            if kind == b"Exif" {
                if exif.len() as u64 + bytes > 256 * 1024 {
                    return Err(Error::Limit);
                }
                exif.extend_from_slice(&source[start as usize..end as usize]);
            } else if kind == b"av01" {
                if extent_count != 1 {
                    return Err(unsupported());
                }
                single_av1 = Some(&source[start as usize..end as usize]);
            }
        }
        if kind == b"Exif" {
            check_exif(&exif)?;
        }
    }
    if !data.is_empty() {
        return Err(unsupported());
    }
    Ok(single_av1)
}

fn check_exif(mut metadata: &[u8]) -> Result<()> {
    if metadata.len() > 256 * 1024 {
        return Err(Error::Limit);
    }
    let offset = u32::from_be_bytes(take(&mut metadata)?) as usize;
    let tiff = metadata.get(offset..).ok_or_else(unsupported)?.to_vec();
    let tags = exif::Reader::new()
        .read_raw(tiff)
        .map_err(|_| unsupported())?;
    if tags
        .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .is_some_and(|value| value.value.get_uint(0) != Some(1))
    {
        return Err(unsupported());
    }
    Ok(())
}

enum PrimaryConfiguration<'a> {
    Av1([u8; 4]),
    Hevc { data: &'a [u8], essential: bool },
}

struct PrimaryProperties<'a> {
    size: (u32, u32),
    configuration: PrimaryConfiguration<'a>,
    color: Option<Color>,
    bit_depth: Option<u8>,
    static_hdr: StaticHdr,
}

fn properties(data: &[u8], primary: u16, format: AssetFormat) -> Result<PrimaryProperties<'_>> {
    let containers = boxes(data)?;
    if containers.len() != 2 {
        return Err(unsupported());
    }
    let properties = boxes(only(&containers, *b"ipco")?)?;
    if !(2..=6).contains(&properties.len()) {
        return Err(unsupported());
    }
    let mut map = full_box(only(&containers, *b"ipma")?)?;
    let count = u32::from_be_bytes(take(&mut map)?);
    let id = u16::from_be_bytes(take(&mut map)?);
    let [length] = take(&mut map)?;
    if count != 1
        || id != primary
        || usize::from(length) != properties.len()
        || map.len() != properties.len()
        || map
            .iter()
            .map(|&association| association & 127)
            .collect::<BTreeSet<_>>()
            != (1..=length).collect()
    {
        return Err(unsupported());
    }
    let mut size = None;
    let mut kinds = BTreeSet::new();
    let mut configuration = None;
    let mut color = None;
    let mut bit_depth = None;
    let mut static_hdr = StaticHdr::default();
    for (index, property) in properties.into_iter().enumerate() {
        if !kinds.insert(property.kind) {
            return Err(unsupported());
        }
        let essential = map.contains(&(0x80 | (index as u8 + 1)));
        match &property.kind {
            b"ispe" => {
                let mut data = full_box(property.data)?;
                size = Some((
                    u32::from_be_bytes(take(&mut data)?),
                    u32::from_be_bytes(take(&mut data)?),
                ));
                if !data.is_empty() {
                    return Err(unsupported());
                }
            }
            b"hvcC"
                if format == AssetFormat::Heic
                    && property.data.len() >= 23
                    && property.data[0] == 1 =>
            {
                configuration = Some(PrimaryConfiguration::Hevc {
                    data: property.data,
                    essential,
                });
            }
            b"av1C" if format == AssetFormat::Avif && essential => {
                configuration = Some(PrimaryConfiguration::Av1(
                    property.data.try_into().map_err(|_| unsupported())?,
                ));
            }
            b"pixi" => bit_depth = Some(pixel_depth(property.data)?),
            b"colr" => color = Some(Color::from_nclx(property.data).ok_or_else(unsupported)?),
            b"clli" | b"mdcv" => static_hdr.include(&property, essential)?,
            _ => return Err(unsupported()),
        }
    }
    let (width, height) = size.ok_or_else(unsupported)?;
    if !(1..=19_200).contains(&width)
        || !(1..=19_200).contains(&height)
        || u64::from(width) * u64::from(height) > 16_000_000
    {
        return Err(Error::Limit);
    }
    Ok(PrimaryProperties {
        size: (width, height),
        configuration: configuration.ok_or_else(unsupported)?,
        color,
        bit_depth,
        static_hdr,
    })
}

fn canvas(bytes: &[u8], format: AssetFormat) -> Result<Picture<'_>> {
    let root = boxes(bytes)?;
    if root.first().map(|item| item.kind) != Some(*b"ftyp")
        || root
            .iter()
            .any(|item| !matches!(&item.kind, b"ftyp" | b"meta" | b"mdat" | b"free" | b"skip"))
    {
        return Err(unsupported());
    }
    let brand = only(&root, *b"ftyp")?;
    if brand.len() < 8 || brand.len() % 4 != 0 {
        return Err(unsupported());
    }
    let compatible = brand[8..].chunks_exact(4);
    let primary_kind = match format {
        AssetFormat::Heic
            if matches!(&brand[..4], b"heic" | b"heix" | b"mif1")
                && compatible
                    .clone()
                    .all(|value| matches!(value, b"heic" | b"heix" | b"mif1"))
                && (&brand[..4] != b"mif1"
                    || compatible
                        .clone()
                        .any(|value| matches!(value, b"heic" | b"heix"))) =>
        {
            *b"hvc1"
        }
        AssetFormat::Avif
            if &brand[..4] == b"avif"
                && compatible
                    .clone()
                    .all(|value| matches!(value, b"avif" | b"mif1" | b"miaf" | b"MA1B")) =>
        {
            *b"av01"
        }
        _ => return Err(unsupported()),
    };
    let meta = boxes(full_box(only(&root, *b"meta")?)?)?;
    if meta.iter().any(|item| {
        !matches!(
            &item.kind,
            b"hdlr" | b"pitm" | b"iloc" | b"iinf" | b"iref" | b"iprp" | b"idat"
        )
    }) {
        return Err(unsupported());
    }
    let handler = full_box(only(&meta, *b"hdlr")?)?;
    if handler.get(4..8) != Some(b"pict") {
        return Err(unsupported());
    }
    let primary = u16::from_be_bytes(
        full_box(only(&meta, *b"pitm")?)?
            .try_into()
            .map_err(|_| unsupported())?,
    );
    let ids = items(only(&meta, *b"iinf")?)?;
    let primary_item = ids
        .get(&primary)
        .filter(|item| !item.hidden)
        .ok_or_else(unsupported)?;
    let media = root
        .iter()
        .filter(|item| item.kind == *b"mdat")
        .map(|item| item.span.clone())
        .collect::<Vec<_>>();
    if primary_item.kind == *b"grid" {
        return grid::parse(bytes, &meta, primary, &ids, &media, primary_kind)
            .map(Picture::Reconstructed);
    }
    if primary_item.kind != primary_kind
        || ids.len() > 32
        || meta.iter().any(|item| item.kind == *b"idat")
        || ids
            .iter()
            .any(|(&id, item)| id != primary && !matches!(&item.kind, b"Exif" | b"mime"))
    {
        return Err(unsupported());
    }
    let mut refs = meta.iter().filter(|entry| entry.kind == *b"iref");
    references(refs.next().map(|entry| entry.data), primary, &ids)?;
    if refs.next().is_some() {
        return Err(unsupported());
    }
    let PrimaryProperties {
        size,
        configuration,
        color,
        bit_depth,
        static_hdr,
    } = properties(only(&meta, *b"iprp")?, primary, format)?;
    match configuration {
        PrimaryConfiguration::Av1(config) => {
            let color = color.ok_or_else(unsupported)?;
            let payload =
                locations(bytes, only(&meta, *b"iloc")?, &ids, &media)?.ok_or_else(unsupported)?;
            if bit_depth != Some(color.profile.bit_depth())
                || !avif::single_frame(payload, size, config, color)
            {
                return Err(unsupported());
            }
            match color.profile {
                YuvProfile::Sdr if !static_hdr.present() => Ok(Picture::LegacySingle(size)),
                YuvProfile::Sdr => Err(unsupported()),
                YuvProfile::Pq | YuvProfile::Hlg => grid::Layout::hdr_single(
                    size,
                    grid::Tile::Av1(primary),
                    Some(color),
                    Some(ChromaPosition::for_av1(config[2] & 3)?),
                    static_hdr,
                )
                .map(Picture::Reconstructed),
            }
        }
        PrimaryConfiguration::Hevc { data, essential } => {
            if data[16] & 3 == 1
                && data[17] & 7 == 0
                && data[18] & 7 == 0
                && bit_depth.is_none_or(|bits| bits == 8)
                && color.is_none_or(|color| color.profile == YuvProfile::Sdr)
                && !static_hdr.present()
            {
                locations(bytes, only(&meta, *b"iloc")?, &ids, &media)?;
                return Ok(Picture::LegacySingle(size));
            }
            if !essential
                || hevc::bit_depth(data)? != 10
                || bit_depth.is_some_and(|bits| bits != 10)
                || color.is_some_and(|color| color.profile == YuvProfile::Sdr)
            {
                return Err(unsupported());
            }
            let extents = grid::extents(bytes, &meta, &ids, &media)?;
            let payload = extents.get(&primary).ok_or_else(unsupported)?;
            let still = hevc::Still::parse(data, payload)?;
            grid::Layout::hdr_single(size, grid::Tile::Hevc(still), color, None, static_hdr)
                .map(Picture::Reconstructed)
        }
    }
}

pub(in crate::project) fn render(
    bytes: &[u8],
    format: AssetFormat,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(RgbImage, RenderProfile)> {
    let dimensions = match canvas(bytes, format)? {
        Picture::LegacySingle(dimensions) => dimensions,
        Picture::Reconstructed(layout) => {
            let (pixels, profile) = grid::decode(bytes, layout, observe)?;
            return Ok((
                pixels,
                match profile {
                    YuvProfile::Sdr => RenderProfile::Grid,
                    YuvProfile::Pq => RenderProfile::PqToSdr,
                    YuvProfile::Hlg => RenderProfile::HlgToSdr,
                },
            ));
        }
    };
    let pixels = crate::assets::privacy_heif_display(bytes, format, observe)
        .map_err(|error| match error {
            Error::Invalid(_) => Error::Link(
                "CLEAN_FORMAT_UNAVAILABLE",
                "A complete SDR HEIF decode is unavailable",
            ),
            error => error,
        })?
        .into_rgb8();
    if pixels.dimensions() != dimensions {
        return Err(Error::Link(
            "CLEAN_FORMAT_UNAVAILABLE",
            "The decoded HEIF canvas differs from the declared primary image",
        ));
    }
    Ok((pixels, RenderProfile::Legacy))
}

pub(in crate::project) fn picture_info(bytes: &[u8], format: AssetFormat) -> Option<PictureInfo> {
    match canvas(bytes, format).ok()? {
        Picture::Reconstructed(layout) => Some(layout.info()),
        Picture::LegacySingle(_) => None,
    }
}
