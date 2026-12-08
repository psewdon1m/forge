use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Seek, Write},
    ops::Range,
    path::Path,
    time::{Duration, Instant},
};

use image::RgbImage;

use super::{
    BoxData, ChromaPosition, Color, Error, Item, PictureInfo, Result, StaticHdr, YuvProfile, avif,
    boxes, check_exif, decoder_pixel_budget, full_box, hevc, hlg, only, pixel_depth, take, uint,
    unsupported,
};
use crate::local_tool::{Scratch, ToolOutput, executable, run_bounded};

const MAX_TILES: usize = 64;
const MAX_PIXELS: u64 = 16_000_000;

pub(super) enum Tile<'a> {
    Av1(u16),
    Hevc(hevc::Still<'a>),
}

pub(super) struct Layout<'a> {
    dimensions: (u32, u32),
    tile_size: (u32, u32),
    columns: usize,
    tiles: Vec<Tile<'a>>,
    bit_depth: u8,
    color: Option<Color>,
    chroma_position: Option<ChromaPosition>,
    is_grid: bool,
    static_hdr: StaticHdr,
}

impl<'a> Layout<'a> {
    pub(super) fn hdr_single(
        dimensions: (u32, u32),
        tile: Tile<'a>,
        color: Option<Color>,
        chroma_position: Option<ChromaPosition>,
        static_hdr: StaticHdr,
    ) -> Result<Self> {
        if !dimensions.0.is_multiple_of(2) || !dimensions.1.is_multiple_of(2) {
            return Err(unsupported());
        }
        Ok(Self {
            dimensions,
            tile_size: dimensions,
            columns: 1,
            tiles: vec![tile],
            bit_depth: 10,
            color,
            chroma_position,
            is_grid: false,
            static_hdr,
        })
    }

    pub(super) fn info(&self) -> PictureInfo {
        PictureInfo {
            width: self.dimensions.0,
            height: self.dimensions.1,
            grid: self.is_grid.then_some((
                self.tiles.len() / self.columns,
                self.columns,
                self.tiles.len(),
            )),
            coded_bit_depth: self.bit_depth,
            declared_color: self.color.map(|color| {
                let profile = match color.profile {
                    YuvProfile::Sdr => "sRGB · Rec.709",
                    YuvProfile::Pq => "PQ · Rec.2020",
                    YuvProfile::Hlg => "HLG · Rec.2020",
                };
                (profile, color.full_range)
            }),
            content_light: self.static_hdr.content_light,
            mastering_display: self.static_hdr.mastering_display,
        }
    }
}

fn checked_size(width: u32, height: u32) -> Result<(u32, u32)> {
    if (1..=19_200).contains(&width)
        && (1..=19_200).contains(&height)
        && u64::from(width) * u64::from(height) <= MAX_PIXELS
    {
        Ok((width, height))
    } else {
        Err(Error::Limit)
    }
}

fn image_size(data: &[u8]) -> Result<(u32, u32)> {
    let mut data = full_box(data)?;
    let width = u32::from_be_bytes(take(&mut data)?);
    let height = u32::from_be_bytes(take(&mut data)?);
    if !data.is_empty() {
        return Err(unsupported());
    }
    checked_size(width, height)
}

fn grid_descriptor(mut bytes: &[u8]) -> Result<((u32, u32), usize, usize)> {
    let [version, flags, rows, columns] = take(&mut bytes)?;
    if version != 0 || flags > 1 {
        return Err(unsupported());
    }
    let field = if flags == 0 { 2 } else { 4 };
    let width = uint(&mut bytes, field)? as u32;
    let height = uint(&mut bytes, field)? as u32;
    if !bytes.is_empty() {
        return Err(unsupported());
    }
    Ok((
        checked_size(width, height)?,
        usize::from(rows) + 1,
        usize::from(columns) + 1,
    ))
}

fn relations(
    data: &[u8],
    items: &BTreeMap<u16, Item>,
    primary: u16,
    coded_kind: [u8; 4],
) -> Result<Vec<u16>> {
    let mut tiles = None;
    let mut descriptions = BTreeSet::new();
    for relation in boxes(full_box(data)?)? {
        let mut entry = relation.data;
        let from = u16::from_be_bytes(take(&mut entry)?);
        let count = usize::from(u16::from_be_bytes(take(&mut entry)?));
        match &relation.kind {
            b"dimg" if from == primary && tiles.is_none() && count != 0 => {
                if count > MAX_TILES {
                    return Err(Error::Limit);
                }
                let ids = (0..count)
                    .map(|_| Ok(u16::from_be_bytes(take(&mut entry)?)))
                    .collect::<Result<Vec<_>>>()?;
                tiles = Some(ids);
            }
            b"cdsc"
                if count == 1
                    && items
                        .get(&from)
                        .is_some_and(|item| matches!(&item.kind, b"Exif" | b"mime"))
                    && descriptions.insert(from)
                    && u16::from_be_bytes(take(&mut entry)?) == primary => {}
            _ => return Err(unsupported()),
        }
        if !entry.is_empty() {
            return Err(unsupported());
        }
    }
    let tiles = tiles.ok_or_else(unsupported)?;
    let named_tiles: BTreeSet<_> = tiles.iter().copied().collect();
    let declared_tiles: BTreeSet<_> = items
        .iter()
        .filter(|(_, item)| item.kind == coded_kind)
        .map(|(&id, _)| id)
        .collect();
    if named_tiles.len() != tiles.len()
        || named_tiles != declared_tiles
        || declared_tiles.len() + descriptions.len() + 1 != items.len()
        || declared_tiles.iter().any(|id| !items[id].hidden)
    {
        return Err(unsupported());
    }
    Ok(tiles)
}

pub(super) fn extents<'a>(
    source: &'a [u8],
    meta: &[BoxData<'a>],
    items: &BTreeMap<u16, Item>,
    media: &[Range<usize>],
) -> Result<BTreeMap<u16, &'a [u8]>> {
    let mut data = only(meta, *b"iloc")?;
    let [version, a, b, c] = take(&mut data)?;
    let [sizes, base_size] = take(&mut data)?;
    let [offset_size, length_size, base_size, index_size] =
        [sizes >> 4, sizes & 15, base_size >> 4, base_size & 15].map(usize::from);
    if version > 1
        || [a, b, c] != [0; 3]
        || index_size != 0
        || ![offset_size, base_size]
            .iter()
            .all(|size| matches!(size, 0 | 4 | 8))
        || !matches!(length_size, 4 | 8)
    {
        return Err(unsupported());
    }
    let count = usize::from(u16::from_be_bytes(take(&mut data)?));
    if count != items.len() {
        return Err(unsupported());
    }
    let mut inline = meta.iter().filter(|item| item.kind == *b"idat");
    let inline_data = inline.next().map(|item| item.data);
    if inline.next().is_some() {
        return Err(unsupported());
    }
    let mut images = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut ranges = Vec::new();
    for _ in 0..count {
        let id = u16::from_be_bytes(take(&mut data)?);
        let kind = &items.get(&id).ok_or_else(unsupported)?.kind;
        let method = if version == 0 {
            0
        } else {
            u16::from_be_bytes(take(&mut data)?)
        };
        let reference = u16::from_be_bytes(take(&mut data)?);
        let base = uint(&mut data, base_size)?;
        let extent_count = u16::from_be_bytes(take(&mut data)?);
        if reference != 0
            || !seen.insert(id)
            || !(1..=16).contains(&extent_count)
            || matches!(kind, b"grid" | b"av01" | b"hvc1") && extent_count != 1
        {
            return Err(unsupported());
        }
        let mut exif = Vec::new();
        for _ in 0..extent_count {
            let start = usize::try_from(
                base.checked_add(uint(&mut data, offset_size)?)
                    .ok_or_else(unsupported)?,
            )
            .map_err(|_| unsupported())?;
            let len = usize::try_from(uint(&mut data, length_size)?).map_err(|_| unsupported())?;
            let end = start
                .checked_add(len)
                .filter(|_| len != 0)
                .ok_or_else(unsupported)?;
            let bytes = match method {
                0 if media
                    .iter()
                    .any(|span| start >= span.start && end <= span.end) =>
                {
                    source.get(start..end)
                }
                1 if !matches!(kind, b"av01" | b"hvc1") => {
                    inline_data.and_then(|bytes| bytes.get(start..end))
                }
                _ => None,
            }
            .ok_or_else(unsupported)?;
            ranges.push((method, start, end));
            match kind {
                b"av01" | b"hvc1" | b"grid" => {
                    images.insert(id, bytes);
                }
                b"Exif" => {
                    if exif.len() + bytes.len() > 256 * 1024 {
                        return Err(Error::Limit);
                    }
                    exif.extend_from_slice(bytes);
                }
                _ => {}
            }
        }
        if kind == b"Exif" {
            check_exif(&exif)?;
        }
    }
    ranges.sort_unstable();
    if !data.is_empty()
        || ranges
            .windows(2)
            .any(|pair| pair[0].0 == pair[1].0 && pair[0].2 > pair[1].1)
    {
        return Err(unsupported());
    }
    Ok(images)
}

#[derive(Clone, Copy)]
enum Configuration<'a> {
    Av1([u8; 4]),
    Hevc(&'a [u8]),
}

#[derive(Default)]
struct Properties<'a> {
    size: Option<(u32, u32)>,
    color: Option<Color>,
    config: Option<Configuration<'a>>,
    bit_depth: Option<u8>,
    static_hdr: StaticHdr,
}

fn image_properties<'a>(
    data: &'a [u8],
    items: &BTreeMap<u16, Item>,
) -> Result<BTreeMap<u16, Properties<'a>>> {
    let containers = boxes(data)?;
    if containers.len() != 2 {
        return Err(unsupported());
    }
    let properties = boxes(only(&containers, *b"ipco")?)?;
    let mut map = only(&containers, *b"ipma")?;
    let [version, a, b, flags] = take(&mut map)?;
    if version != 0 || a != 0 || b != 0 || flags > 1 {
        return Err(unsupported());
    }
    let wide = flags == 1;
    let essential = if wide { 0x8000 } else { 0x80 };
    let count = usize::try_from(u32::from_be_bytes(take(&mut map)?)).map_err(|_| unsupported())?;
    if count > items.len() {
        return Err(unsupported());
    }
    let mut result = BTreeMap::new();
    let mut used = BTreeSet::new();
    for _ in 0..count {
        let id = u16::from_be_bytes(take(&mut map)?);
        let [associations] = take(&mut map)?;
        let kind = &items.get(&id).ok_or_else(unsupported)?.kind;
        if !matches!(kind, b"grid" | b"av01" | b"hvc1")
            || !(1..=6).contains(&associations)
            || result.contains_key(&id)
        {
            return Err(unsupported());
        }
        let mut item = Properties::default();
        let mut kinds = BTreeSet::new();
        for _ in 0..associations {
            let association = if wide {
                u16::from_be_bytes(take(&mut map)?)
            } else {
                u16::from(take::<1>(&mut map)?[0])
            };
            let index = usize::from(association & (essential - 1))
                .checked_sub(1)
                .ok_or_else(unsupported)?;
            let property = properties.get(index).ok_or_else(unsupported)?;
            if !kinds.insert(property.kind) {
                return Err(unsupported());
            }
            used.insert(index);
            match &property.kind {
                b"ispe" => item.size = Some(image_size(property.data)?),
                b"colr" => {
                    item.color = Some(Color::from_nclx(property.data).ok_or_else(unsupported)?)
                }
                b"pixi" => item.bit_depth = Some(pixel_depth(property.data)?),
                b"clli" | b"mdcv" => item
                    .static_hdr
                    .include(property, association & essential != 0)?,
                b"av1C" if kind == b"av01" && association & essential != 0 => {
                    item.config = Some(Configuration::Av1(
                        property.data.try_into().map_err(|_| unsupported())?,
                    ));
                }
                b"hvcC" if kind == b"hvc1" && association & essential != 0 => {
                    item.config = Some(Configuration::Hevc(property.data));
                }
                _ => return Err(unsupported()),
            }
        }
        result.insert(id, item);
    }
    if !map.is_empty() || used.len() != properties.len() {
        return Err(unsupported());
    }
    Ok(result)
}

fn agree<T: Copy + Eq>(observed: &mut Option<T>, value: T) -> Result<()> {
    if observed.is_some_and(|previous| previous != value) {
        return Err(unsupported());
    }
    *observed = Some(value);
    Ok(())
}

pub(super) fn parse<'a>(
    bytes: &'a [u8],
    meta: &[BoxData<'a>],
    primary: u16,
    items: &BTreeMap<u16, Item>,
    media: &[Range<usize>],
    coded_kind: [u8; 4],
) -> Result<Layout<'a>> {
    let ids = relations(only(meta, *b"iref")?, items, primary, coded_kind)?;
    let images = extents(bytes, meta, items, media)?;
    let (dimensions, rows, columns) =
        grid_descriptor(images.get(&primary).ok_or_else(unsupported)?)?;
    let count = rows * columns;
    if count > MAX_TILES {
        return Err(Error::Limit);
    }
    if count != ids.len() {
        return Err(unsupported());
    }
    let properties = image_properties(only(meta, *b"iprp")?, items)?;
    let root = properties.get(&primary).ok_or_else(unsupported)?;
    if root.size != Some(dimensions) || coded_kind == *b"av01" && root.bit_depth.is_none() {
        return Err(unsupported());
    }
    let first = properties.get(&ids[0]).ok_or_else(unsupported)?;
    let (width, height) = first.size.ok_or_else(unsupported)?;
    let columns_u32 = columns as u32;
    let rows_u32 = rows as u32;
    if width < 64
        || height < 64
        || width % 2 != 0
        || height % 2 != 0
        || dimensions.0 % 2 != 0
        || dimensions.1 % 2 != 0
        || width * (columns_u32 - 1) >= dimensions.0
        || width * columns_u32 < dimensions.0
        || height * (rows_u32 - 1) >= dimensions.1
        || height * rows_u32 < dimensions.1
    {
        return Err(unsupported());
    }
    if u64::from(width) * u64::from(height) * count as u64 > MAX_PIXELS {
        return Err(Error::Limit);
    }
    let mut chroma_position = None;
    let mut color = root.color;
    let mut bit_depth = root.bit_depth;
    let mut static_hdr = root.static_hdr;
    let mut tiles = Vec::with_capacity(count);
    for id in ids {
        let tile = properties.get(&id).ok_or_else(unsupported)?;
        let payload = images.get(&id).ok_or_else(unsupported)?;
        if tile.size != Some((width, height)) {
            return Err(unsupported());
        }
        let (coded, coded_depth) = match tile.config.ok_or_else(unsupported)? {
            Configuration::Av1(config) => {
                let declared = tile.color.or(root.color).ok_or_else(unsupported)?;
                agree(&mut color, declared)?;
                agree(
                    &mut chroma_position,
                    ChromaPosition::for_av1(config[2] & 3)?,
                )?;
                if !avif::single_frame(payload, (width, height), config, declared) {
                    return Err(unsupported());
                }
                (Tile::Av1(id), declared.profile.bit_depth())
            }
            Configuration::Hevc(config) => {
                if let Some(declared) = tile.color {
                    agree(&mut color, declared)?;
                }
                let still = hevc::Still::parse(config, payload)?;
                let depth = still.bit_depth;
                (Tile::Hevc(still), depth)
            }
        };
        agree(&mut bit_depth, coded_depth)?;
        if tile
            .color
            .is_some_and(|color| color.profile.bit_depth() != coded_depth)
            || tile.bit_depth.is_some_and(|bits| bits != coded_depth)
        {
            return Err(unsupported());
        }
        static_hdr.content_light |= tile.static_hdr.content_light;
        static_hdr.mastering_display |= tile.static_hdr.mastering_display;
        tiles.push(coded);
    }
    let bit_depth = bit_depth.ok_or_else(unsupported)?;
    if color.is_some_and(|color| color.profile.bit_depth() != bit_depth)
        || bit_depth == 8 && static_hdr.present()
    {
        return Err(unsupported());
    }
    Ok(Layout {
        dimensions,
        tile_size: (width, height),
        columns,
        tiles,
        bit_depth,
        color,
        chroma_position,
        is_grid: true,
        static_hdr,
    })
}

fn read_pixels(
    program: &Path,
    directory: &Path,
    args: &[&str],
    input: File,
    deadline: Instant,
    bytes: usize,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<Vec<u8>> {
    let timeout = deadline
        .checked_duration_since(Instant::now())
        .ok_or(Error::Limit)?;
    match run_bounded(
        program,
        directory,
        args,
        input.into(),
        (timeout, bytes as u64),
        observe,
    )? {
        ToolOutput::Complete(frames) if frames.len() == bytes => Ok(frames),
        ToolOutput::TimedOut | ToolOutput::OutputLimit => Err(Error::Limit),
        _ => Err(unsupported()),
    }
}

fn rgb_filter(color: Color, chroma: ChromaPosition) -> String {
    let range = if color.full_range { "pc" } else { "tv" };
    match color.profile {
        YuvProfile::Sdr => {
            let chroma = chroma.scale_options();
            format!(
                "scale=in_color_matrix=bt709:in_range={range}:out_range=pc:flags=accurate_rnd+full_chroma_int{chroma},format=rgb24"
            )
        }
        YuvProfile::Pq => {
            let chroma = chroma.zscale_input();
            let range = if color.full_range { "full" } else { "limited" };
            // Work in linear Rec.709 with a fixed 100 cd/m² reference and the PQ maximum.
            format!(
                concat!(
                    "zscale=pin=2020:min=2020_ncl:tin=smpte2084:rin={}:cin={}:p=709:m=gbr:t=linear:r=full:npl=100,",
                    "format=gbrpf32le,tonemap=mobius:param=0.3:desat=0:peak=100,",
                    "zscale=pin=709:min=gbr:tin=linear:rin=full:p=709:m=gbr:t=iec61966-2-1:r=full:npl=100,",
                    "format=gbrp,scale=out_range=pc,format=rgb24"
                ),
                range, chroma
            )
        }
        YuvProfile::Hlg => {
            let range = if color.full_range { "full" } else { "limited" };
            let chroma = chroma.zscale_input();
            format!(
                "zscale=pin=2020:min=2020_ncl:tin=arib-std-b67:rin={range}:cin={chroma}:p=2020:m=gbr:t=arib-std-b67:r=full,format=gbrp16le"
            )
        }
    }
}

struct RasterInput<'a> {
    file: File,
    dimensions: (u32, u32),
    pixel_format: &'a str,
}

fn filter_pixels(
    program: &Path,
    directory: &Path,
    input: RasterInput<'_>,
    filter: &str,
    bytes: usize,
    deadline: Instant,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<Vec<u8>> {
    let (width, height) = input.dimensions;
    let size = format!("{width}x{height}");
    let args = [
        "-hide_banner",
        "-v",
        "error",
        "-nostdin",
        "-xerror",
        "-noauto_conversion_filters",
        "-max_alloc",
        "134217728",
        "-filter_threads",
        "1",
        "-protocol_whitelist",
        "fd,pipe",
        "-f",
        "rawvideo",
        "-pixel_format",
        input.pixel_format,
        "-video_size",
        &size,
        "-i",
        "fd:",
        "-frames:v",
        "1",
        "-vf",
        filter,
        "-threads",
        "1",
        "-c:v",
        "rawvideo",
        "-f",
        "rawvideo",
        "pipe:1",
    ];
    read_pixels(
        program, directory, &args, input.file, deadline, bytes, observe,
    )
}

pub(super) fn decode(
    bytes: &[u8],
    layout: Layout<'_>,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<(RgbImage, YuvProfile)> {
    let ffmpeg = executable("FORGE_MEDIA_FFMPEG", "ffmpeg").ok_or_else(unsupported)?;
    let (scratch, probe) = if matches!(layout.tiles.first(), Some(Tile::Hevc(_))) {
        (
            Scratch::empty("tile.hevc")?,
            executable("FORGE_METADATA_FFPROBE", "ffprobe"),
        )
    } else {
        (Scratch::new("grid.avif", bytes)?, None)
    };
    let deadline = Instant::now() + Duration::from_secs(30);
    let (width, height) = (layout.dimensions.0 as usize, layout.dimensions.1 as usize);
    let (tile_width, tile_height) = (layout.tile_size.0 as usize, layout.tile_size.1 as usize);
    let pixel_budget = decoder_pixel_budget(layout.tile_size).to_string();
    let sample_bytes = usize::from(layout.bit_depth.div_ceil(8));
    let mut canvas = vec![0; width * height * 3 / 2 * sample_bytes];
    let (pixel_format, input_filter) = if layout.bit_depth == 8 {
        ("yuv420p", "format=pix_fmts=yuv420p|yuvj420p")
    } else {
        ("yuv420p10le", "format=pix_fmts=yuv420p10le")
    };
    let mut color = layout.color;
    let mut chroma_position = layout.chroma_position;
    for (index, tile) in layout.tiles.into_iter().enumerate() {
        observe()?;
        let (demuxer, selection, input) = match tile {
            Tile::Av1(id) => ("mov", format!("0:i:{id}"), File::open(&scratch.file)?),
            Tile::Hevc(still) => {
                let mut input = super::super::ephemeral()?;
                still.write_annex_b(&mut input)?;
                input.rewind()?;
                let (frame_color, frame_chroma) = hevc::probe_frame(
                    probe.as_deref().ok_or_else(unsupported)?,
                    &scratch.directory,
                    input.try_clone()?,
                    layout.tile_size,
                    deadline,
                    observe,
                )?;
                if frame_color.profile.bit_depth() != layout.bit_depth
                    || still.hlg_hint && frame_color.profile != YuvProfile::Hlg
                {
                    return Err(unsupported());
                }
                agree(&mut color, frame_color)?;
                agree(&mut chroma_position, frame_chroma)?;
                input.rewind()?;
                ("hevc", "0:v:0".to_owned(), input)
            }
        };
        let args = [
            "-hide_banner",
            "-v",
            "error",
            "-nostdin",
            "-xerror",
            "-noauto_conversion_filters",
            "-max_alloc",
            "134217728",
            "-protocol_whitelist",
            "fd,pipe",
            "-f",
            demuxer,
            "-threads",
            "2",
            "-max_pixels",
            &pixel_budget,
            "-err_detect",
            "explode",
            "-noautorotate",
            "-i",
            "fd:",
            "-map",
            &selection,
            "-frames:v",
            "1",
            "-vf",
            input_filter,
            "-threads",
            "1",
            "-c:v",
            "rawvideo",
            "-f",
            "rawvideo",
            "pipe:1",
        ];
        let tile = read_pixels(
            &ffmpeg,
            &scratch.directory,
            &args,
            input,
            deadline,
            tile_width * tile_height * 3 / 2 * sample_bytes,
            observe,
        )?;
        let mut target_plane = 0;
        let mut tile_plane = 0;
        for subsampling in [1, 2, 2] {
            let target_stride = width / subsampling * sample_bytes;
            let tile_stride = tile_width / subsampling * sample_bytes;
            let x = (index % layout.columns) * tile_stride;
            let y = (index / layout.columns) * tile_height / subsampling;
            let visible_width = (target_stride - x).min(tile_stride);
            let visible_height = (height / subsampling - y).min(tile_height / subsampling);
            for row in 0..visible_height {
                let from = tile_plane + row * tile_stride;
                let into = target_plane + (y + row) * target_stride + x;
                canvas[into..into + visible_width]
                    .copy_from_slice(&tile[from..from + visible_width]);
            }
            target_plane += target_stride * height / subsampling;
            tile_plane += tile_stride * tile_height / subsampling;
        }
    }
    let mut input = super::super::ephemeral()?;
    input.write_all(&canvas)?;
    input.rewind()?;
    drop(canvas);
    let color = color.ok_or_else(unsupported)?;
    let chroma = chroma_position.ok_or_else(unsupported)?;
    let input = RasterInput {
        file: input,
        dimensions: layout.dimensions,
        pixel_format,
    };
    let hlg = color.profile == YuvProfile::Hlg;
    let converted = filter_pixels(
        &ffmpeg,
        &scratch.directory,
        input,
        &rgb_filter(color, chroma),
        width * height * if hlg { 6 } else { 3 },
        deadline,
        observe,
    )?;
    let rgb = if hlg {
        hlg::rgb8(&converted, &mut || {
            if Instant::now() >= deadline {
                return Err(Error::Limit);
            }
            observe()
        })?
    } else {
        converted
    };
    let image = RgbImage::from_raw(layout.dimensions.0, layout.dimensions.1, rgb)
        .ok_or_else(unsupported)?;
    Ok((image, color.profile))
}
