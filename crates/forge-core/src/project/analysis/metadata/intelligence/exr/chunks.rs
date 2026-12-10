use std::time::Instant;

use serde_json::json;

use super::{CHUNKS, Intelligence, Issue, MULTIPART, NON_IMAGE, Part, TILED, le};

const MAX_CHUNKS: usize = 32 * 1024;

pub(super) fn inspect(
    report: &mut Intelligence,
    file: &str,
    bytes: &[u8],
    version: u32,
    parts: &[Part<'_>],
    table_start: usize,
    deadline: Instant,
) -> Result<(), Issue> {
    let multipart = version & MULTIPART != 0;
    let mut tables = Vec::new();
    let mut count = 0;
    let mut has_deep = false;
    for part in parts {
        if Instant::now() >= deadline {
            return Err(Issue::InspectionTimeout);
        }
        let layout = Layout::new(part, version)?;
        has_deep |= layout.deep;
        let expected = layout.expected(part, MAX_CHUNKS - count)?;
        if let Some(declared) = part.value(b"chunkCount", b"int")? {
            if declared.len() != 4
                || u32::from_le_bytes(le(declared, 0).expect("chunk count")) as usize
                    != expected.len()
            {
                return Err(Issue::ExrChunkCountInvalid);
            }
        } else if multipart || layout.deep {
            return Err(Issue::ExrChunkCountInvalid);
        }
        let start = table_start + 8 * count;
        count += expected.len();
        tables.push((start..table_start + 8 * count, layout, expected));
    }
    if has_deep != (version & NON_IMAGE != 0) {
        return Err(Issue::ExrProfileUnsupported);
    }
    let table_end = table_start + 8 * count;
    if table_end > bytes.len() {
        return Err(Issue::ExrChunkTableInvalid);
    }
    let mut records = Vec::with_capacity(count);
    for (part, (range, _, expected)) in tables.iter().enumerate() {
        for (entry, &expected) in bytes[range.clone()].chunks_exact(8).zip(expected) {
            let offset =
                usize::try_from(u64::from_le_bytes(entry.try_into().expect("table entry")))
                    .map_err(|_| Issue::ExrChunkRangeInvalid)?;
            if offset < table_end || offset >= bytes.len() {
                return Err(Issue::ExrChunkRangeInvalid);
            }
            records.push((offset, part, expected));
        }
    }
    records.sort_unstable_by_key(|record| record.0);
    if records.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(Issue::ExrChunkOverlap);
    }
    let mut previous_end = table_end;
    let mut unreferenced = 0;
    for (offset, part, expected) in records {
        if Instant::now() >= deadline {
            return Err(Issue::InspectionTimeout);
        }
        if offset < previous_end {
            return Err(Issue::ExrChunkOverlap);
        }
        unreferenced += offset - previous_end;
        let layout = &tables[part].1;
        previous_end =
            layout.chunk_end(bytes, offset, multipart.then_some(part as i32), expected)?;
    }
    unreferenced += bytes.len() - previous_end;
    for (index, (range, _, expected)) in tables.iter().enumerate() {
        report.fact(
            file,
            CHUNKS,
            &format!("Part {} · offset table", index + 1),
            json!({"offset": range.start, "bytes": range.len(), "checkedChunks": expected.len()}),
        );
    }
    report.metric(file, CHUNKS, "Checked chunk entries", json!(count));
    report.metric(
        file,
        CHUNKS,
        "Bytes outside the declared chunk ranges",
        json!(unreferenced),
    );
    Ok(())
}

struct Layout {
    window: [i32; 4],
    compression: u8,
    lines_per_chunk: u64,
    tiles: Option<Tiles>,
    deep: bool,
}

struct Tiles {
    width: u64,
    height: u64,
    mode: u8,
    round_up: bool,
}

#[derive(Clone, Copy)]
struct Expected {
    coordinates: Coordinates,
    unpacked: Option<u64>,
    sample_count_bytes: u64,
}

#[derive(Clone, Copy)]
enum Coordinates {
    Scanline(i32),
    Tile([i32; 4]),
}

impl Layout {
    fn new(part: &Part<'_>, version: u32) -> Result<Self, Issue> {
        let (tiled, deep) = match part.value(b"type", b"string")? {
            Some(b"scanlineimage") => (false, false),
            Some(b"tiledimage") => (true, false),
            Some(b"deepscanline") => (false, true),
            Some(b"deeptile") => (true, true),
            None if version & (MULTIPART | NON_IMAGE) == 0 => (version & TILED != 0, false),
            _ => return Err(Issue::ExrProfileUnsupported),
        };
        if version & (MULTIPART | NON_IMAGE) == 0 && tiled != (version & TILED != 0) {
            return Err(Issue::ExrProfileUnsupported);
        }
        if deep && part.value(b"version", b"int")? != Some(&1_i32.to_le_bytes()) {
            return Err(Issue::ExrProfileUnsupported);
        }
        let window = part
            .value(b"dataWindow", b"box2i")?
            .filter(|value| value.len() == 16)
            .ok_or(Issue::ExrHeaderInvalid)?;
        let window = [0, 4, 8, 12].map(|i| i32::from_le_bytes(le(window, i).expect("data window")));
        if window[0] > window[2] || window[1] > window[3] {
            return Err(Issue::ExrHeaderInvalid);
        }

        let Some(&[compression]) = part.value(b"compression", b"compression")? else {
            return Err(Issue::ExrHeaderInvalid);
        };
        let lines_per_chunk = match compression {
            0..=2 | 13 => 1,
            3 | 5 => 16,
            4 | 6..=8 | 11 => 32,
            9 | 10 | 12 => 256,
            _ => return Err(Issue::ExrProfileUnsupported),
        };
        if deep && !matches!(compression, 0..=3 | 13) {
            return Err(Issue::ExrProfileUnsupported);
        }
        let tiles = if tiled {
            let value = part
                .value(b"tiles", b"tiledesc")?
                .filter(|value| value.len() == 9)
                .ok_or(Issue::ExrHeaderInvalid)?;
            let width = u64::from(u32::from_le_bytes(le(value, 0).expect("tile width")));
            let height = u64::from(u32::from_le_bytes(le(value, 4).expect("tile height")));
            let mode = value[8] & 0x0f;
            if width == 0 || height == 0 || mode > 2 || value[8] & 0xe0 != 0 {
                return Err(Issue::ExrHeaderInvalid);
            }
            Some(Tiles {
                width,
                height,
                mode,
                round_up: value[8] & 0x10 != 0,
            })
        } else {
            None
        };
        if part.channels.iter().any(|channel| {
            let [x, y] = channel.sampling;
            if tiled || deep {
                (x, y) != (1, 1)
            } else {
                let [min_x, min_y, max_x, max_y] = window.map(i64::from);
                min_x % i64::from(x) != 0
                    || min_y % i64::from(y) != 0
                    || (max_x - min_x + 1) % i64::from(x) != 0
                    || (max_y - min_y + 1) % i64::from(y) != 0
            }
        }) {
            return Err(Issue::ExrChannelListInvalid);
        }
        Ok(Self {
            window,
            compression,
            lines_per_chunk,
            tiles,
            deep,
        })
    }

    fn expected(&self, part: &Part<'_>, limit: usize) -> Result<Vec<Expected>, Issue> {
        let [x_min, y_min, x_max, y_max] = self.window.map(i64::from);
        let width = (x_max - x_min + 1) as u64;
        let height = (y_max - y_min + 1) as u64;
        if let Some(tiles) = &self.tiles {
            let sample_bytes = part
                .channels
                .iter()
                .map(|channel| sample_bytes(channel.sample_type))
                .sum();
            return tiles.expected(width, height, self.deep, sample_bytes, limit);
        }
        let count = height.div_ceil(self.lines_per_chunk);
        require_capacity(count, limit)?;
        let mut expected = Vec::with_capacity(count as usize);
        for index in 0..count {
            let top = y_min + (index * self.lines_per_chunk) as i64;
            let bottom = (top + self.lines_per_chunk as i64 - 1).min(y_max);
            let unpacked = if self.deep {
                None
            } else {
                let bytes = part
                    .channels
                    .iter()
                    .map(|channel| {
                        let [x, y] = channel.sampling.map(i64::from);
                        let rows = (bottom.div_euclid(y) - (top - 1).div_euclid(y)) as u64;
                        (width / x as u64) * rows * sample_bytes(channel.sample_type)
                    })
                    .sum();
                Some(bytes)
            };
            expected.push(Expected {
                coordinates: Coordinates::Scanline(top as i32),
                unpacked,
                sample_count_bytes: width * (bottom - top + 1) as u64 * 4,
            });
        }
        Ok(expected)
    }

    fn chunk_end(
        &self,
        bytes: &[u8],
        offset: usize,
        part: Option<i32>,
        expected: Expected,
    ) -> Result<usize, Issue> {
        let content = bytes.get(offset..).ok_or(Issue::ExrChunkRangeInvalid)?;
        let mut skip = 0;
        if let Some(part) = part {
            let actual = le(content, 0).map(i32::from_le_bytes);
            if actual != Some(part) {
                return Err(Issue::ExrChunkPartInvalid);
            }
            skip = 4;
        }
        let coordinates: &[i32] = match &expected.coordinates {
            Coordinates::Scanline(y) => std::slice::from_ref(y),
            Coordinates::Tile(values) => values,
        };
        for &coordinate in coordinates {
            let actual = le(content, skip)
                .map(i32::from_le_bytes)
                .ok_or(Issue::ExrChunkRangeInvalid)?;
            if actual != coordinate {
                return Err(Issue::ExrChunkCoordinatesInvalid);
            }
            skip += 4;
        }
        let tail = &content[skip..];
        let total = if let Some(unpacked) = expected.unpacked {
            let packed = le(tail, 0)
                .map(i32::from_le_bytes)
                .and_then(|size| u64::try_from(size).ok())
                .ok_or(Issue::ExrChunkRangeInvalid)?;
            if !self.valid_packed_size(packed, unpacked) {
                return Err(Issue::ExrChunkRangeInvalid);
            }
            4 + packed
        } else {
            let size = |offset| {
                le(tail, offset)
                    .map(u64::from_le_bytes)
                    .ok_or(Issue::ExrChunkRangeInvalid)
            };
            let sample_counts = size(0)?;
            let packed = size(8)?;
            let unpacked = size(16)?;
            if !self.valid_packed_size(sample_counts, expected.sample_count_bytes)
                || !self.valid_packed_size(packed, unpacked)
            {
                return Err(Issue::ExrChunkRangeInvalid);
            }
            // The two packed sections must fit before using the declared lengths.
            24u64
                .checked_add(sample_counts)
                .and_then(|end| end.checked_add(packed))
                .ok_or(Issue::ExrChunkRangeInvalid)?
        };
        if total > tail.len() as u64 {
            return Err(Issue::ExrChunkRangeInvalid);
        }
        Ok(offset + skip + total as usize)
    }

    fn valid_packed_size(&self, packed: u64, unpacked: u64) -> bool {
        packed <= unpacked
            && (packed == 0) == (unpacked == 0)
            && (self.compression != 0 || packed == unpacked)
    }
}

impl Tiles {
    fn expected(
        &self,
        width: u64,
        height: u64,
        deep: bool,
        sample_bytes: u64,
        limit: usize,
    ) -> Result<Vec<Expected>, Issue> {
        let mut chunks = Vec::new();
        let levels = match self.mode {
            0 => vec![(0, 0)],
            1 => (0..self.level_count(width.max(height)))
                .map(|level| (level, level))
                .collect(),
            _ => (0..self.level_count(height))
                .flat_map(|y| (0..self.level_count(width)).map(move |x| (x, y)))
                .collect(),
        };
        for (level_x, level_y) in levels {
            let width = self.level_size(width, level_x);
            let height = self.level_size(height, level_y);
            let count_x = width.div_ceil(self.width);
            let count_y = height.div_ceil(self.height);
            let count = count_x
                .checked_mul(count_y)
                .ok_or(Issue::ExrInventoryLimit)?;
            require_capacity(count, limit - chunks.len())?;
            for y in 0..count_y {
                for x in 0..count_x {
                    let tile_width = self.width.min(width - x * self.width);
                    let tile_height = self.height.min(height - y * self.height);
                    let pixels = tile_width
                        .checked_mul(tile_height)
                        .ok_or(Issue::ExrInventoryLimit)?;
                    let unpacked = if deep {
                        None
                    } else {
                        Some(
                            pixels
                                .checked_mul(sample_bytes)
                                .ok_or(Issue::ExrInventoryLimit)?,
                        )
                    };
                    chunks.push(Expected {
                        coordinates: Coordinates::Tile([
                            x as i32,
                            y as i32,
                            level_x as i32,
                            level_y as i32,
                        ]),
                        unpacked,
                        sample_count_bytes: pixels
                            .checked_mul(4)
                            .ok_or(Issue::ExrInventoryLimit)?,
                    });
                }
            }
        }
        Ok(chunks)
    }

    fn level_count(&self, size: u64) -> u32 {
        let rounded = if self.round_up {
            size.next_power_of_two()
        } else {
            size
        };
        rounded.ilog2() + 1
    }

    fn level_size(&self, size: u64, level: u32) -> u64 {
        let divisor = 1 << level;
        let size = if self.round_up {
            size.div_ceil(divisor)
        } else {
            size / divisor
        };
        size.max(1)
    }
}

fn require_capacity(count: u64, limit: usize) -> Result<(), Issue> {
    if count > limit as u64 {
        Err(Issue::ExrInventoryLimit)
    } else {
        Ok(())
    }
}

fn sample_bytes(sample_type: &str) -> u64 {
    if sample_type == "HALF" { 2 } else { 4 }
}
