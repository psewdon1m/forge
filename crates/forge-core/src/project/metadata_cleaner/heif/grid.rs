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
    AvifGridInfo, BoxData, Error, Item, Result, avif, boxes, check_exif, full_box, only, take,
    uint, unsupported,
};
use crate::local_tool::{Scratch, ToolOutput, executable, run_bounded};

const MAX_TILES: usize = 64;
const MAX_PIXELS: u64 = 16_000_000;

pub(super) struct Layout {
    dimensions: (u32, u32),
    tile_size: (u32, u32),
    columns: usize,
    tiles: Vec<u16>,
    color: avif::Color,
    chroma_position: u8,
}

impl Layout {
    pub(super) fn info(&self) -> AvifGridInfo {
        AvifGridInfo {
            width: self.dimensions.0,
            height: self.dimensions.1,
            rows: self.tiles.len() / self.columns,
            columns: self.columns,
            coded_tiles: self.tiles.len(),
            full_range: self.color.full_range,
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

fn relations(data: &[u8], items: &BTreeMap<u16, Item>, primary: u16) -> Result<Vec<u16>> {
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
        .filter(|(_, item)| item.kind == *b"av01")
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

fn extents<'a>(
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
            || matches!(kind, b"grid" | b"av01") && extent_count != 1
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
                1 if kind != b"av01" => inline_data.and_then(|bytes| bytes.get(start..end)),
                _ => None,
            }
            .ok_or_else(unsupported)?;
            ranges.push((method, start, end));
            match kind {
                b"av01" | b"grid" => {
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

#[derive(Default)]
struct Properties {
    size: Option<(u32, u32)>,
    color: Option<avif::Color>,
    config: Option<[u8; 4]>,
    pixi: bool,
}

fn image_properties(data: &[u8], items: &BTreeMap<u16, Item>) -> Result<BTreeMap<u16, Properties>> {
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
        if !matches!(kind, b"grid" | b"av01")
            || !(1..=4).contains(&associations)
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
                    item.color =
                        Some(avif::Color::from_nclx(property.data).ok_or_else(unsupported)?)
                }
                b"pixi" if full_box(property.data)? == [3, 8, 8, 8] => item.pixi = true,
                b"av1C" if kind == b"av01" && association & essential != 0 => {
                    item.config = Some(property.data.try_into().map_err(|_| unsupported())?);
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

pub(super) fn parse(
    bytes: &[u8],
    meta: &[BoxData<'_>],
    primary: u16,
    items: &BTreeMap<u16, Item>,
    media: &[Range<usize>],
) -> Result<Layout> {
    let tiles = relations(only(meta, *b"iref")?, items, primary)?;
    let images = extents(bytes, meta, items, media)?;
    let (dimensions, rows, columns) =
        grid_descriptor(images.get(&primary).ok_or_else(unsupported)?)?;
    let count = rows * columns;
    if count > MAX_TILES {
        return Err(Error::Limit);
    }
    if count != tiles.len() {
        return Err(unsupported());
    }
    let properties = image_properties(only(meta, *b"iprp")?, items)?;
    let root = properties.get(&primary).ok_or_else(unsupported)?;
    if root.size != Some(dimensions) || !root.pixi {
        return Err(unsupported());
    }
    let first = properties.get(&tiles[0]).ok_or_else(unsupported)?;
    let (width, height) = first.size.ok_or_else(unsupported)?;
    let color = root.color.or(first.color).ok_or_else(unsupported)?;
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
    let chroma_position = first.config.ok_or_else(unsupported)?[2] & 3;
    for id in &tiles {
        let tile = properties.get(id).ok_or_else(unsupported)?;
        let config = tile.config.ok_or_else(unsupported)?;
        if tile.size != Some((width, height))
            || tile.color.or(root.color) != Some(color)
            || config[2] & 3 != chroma_position
            || !avif::single_frame(
                images.get(id).ok_or_else(unsupported)?,
                (width, height),
                config,
                color,
            )
        {
            return Err(unsupported());
        }
    }
    Ok(Layout {
        dimensions,
        tile_size: (width, height),
        columns,
        tiles,
        color,
        chroma_position,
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

pub(super) fn decode(
    bytes: &[u8],
    layout: Layout,
    observe: &mut impl FnMut() -> Result<()>,
) -> Result<RgbImage> {
    let ffmpeg = executable("FORGE_MEDIA_FFMPEG", "ffmpeg").ok_or_else(unsupported)?;
    let scratch = Scratch::new("grid.avif", bytes)?;
    let deadline = Instant::now() + Duration::from_secs(30);
    let (width, height) = (layout.dimensions.0 as usize, layout.dimensions.1 as usize);
    let (tile_width, tile_height) = (layout.tile_size.0 as usize, layout.tile_size.1 as usize);
    let mut canvas = vec![0; width * height * 3 / 2];
    for (index, id) in layout.tiles.into_iter().enumerate() {
        observe()?;
        let selection = format!("0:i:{id}");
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
            "mov",
            "-threads",
            "2",
            "-max_pixels",
            "16000000",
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
            "format=pix_fmts=yuv420p|yuvj420p",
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
            File::open(&scratch.file)?,
            deadline,
            tile_width * tile_height * 3 / 2,
            observe,
        )?;
        let mut target_plane = 0;
        let mut tile_plane = 0;
        for subsampling in [1, 2, 2] {
            let target_stride = width / subsampling;
            let tile_stride = tile_width / subsampling;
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
    let size = format!("{width}x{height}");
    let range = if layout.color.full_range { "pc" } else { "tv" };
    let chroma = match layout.chroma_position {
        1 => ":in_h_chr_pos=0:in_v_chr_pos=128",
        2 => ":in_h_chr_pos=0:in_v_chr_pos=0",
        _ => "",
    };
    let convert = format!(
        "scale=in_color_matrix=bt709:in_range={range}:out_range=pc:flags=accurate_rnd+full_chroma_int{chroma},format=rgb24"
    );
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
        "yuv420p",
        "-video_size",
        &size,
        "-i",
        "fd:",
        "-frames:v",
        "1",
        "-vf",
        &convert,
        "-threads",
        "1",
        "-c:v",
        "rawvideo",
        "-f",
        "rawvideo",
        "pipe:1",
    ];
    let rgb = read_pixels(
        &ffmpeg,
        &scratch.directory,
        &args,
        input,
        deadline,
        width * height * 3,
        observe,
    )?;
    RgbImage::from_raw(layout.dimensions.0, layout.dimensions.1, rgb).ok_or_else(unsupported)
}
