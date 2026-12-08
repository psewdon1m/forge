#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Color {
    pub(super) full_range: bool,
}

impl Color {
    pub(super) fn from_nclx(value: &[u8]) -> Option<Self> {
        matches!(
            value,
            b"nclx\0\x01\0\x0d\0\x01\0" | b"nclx\0\x01\0\x0d\0\x01\x80"
        )
        .then(|| Self {
            full_range: value[10] == 0x80,
        })
    }
}

struct Bits<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl Bits<'_> {
    fn take(&mut self, count: u32) -> Option<u32> {
        let end = self.offset.checked_add(count as usize)?;
        if end > self.bytes.len().checked_mul(8)? {
            return None;
        }
        let value = (self.offset..end).fold(0, |value, bit| {
            (value << 1) | u32::from((self.bytes[bit / 8] >> (7 - bit % 8)) & 1)
        });
        self.offset = end;
        Some(value)
    }
}

fn obu<'a>(input: &mut &'a [u8]) -> Option<(u8, &'a [u8])> {
    let (&header, tail) = input.split_first()?;
    // This profile uses explicit payload sizes and a single temporal and spatial layer.
    if header & 0x87 != 2 {
        return None;
    }
    let mut length = 0usize;
    for (index, &byte) in tail.iter().take(4).enumerate() {
        length |= usize::from(byte & 0x7f) << (7 * index);
        if byte & 0x80 == 0 {
            let (payload, rest) = tail[index + 1..].split_at_checked(length)?;
            *input = rest;
            return Some((header >> 3, payload));
        }
    }
    None
}

fn sequence_header(sequence: &[u8], dimensions: (u32, u32), color: Color) -> Option<[u8; 4]> {
    let mut bits = Bits {
        bytes: sequence,
        offset: 0,
    };
    if bits.take(5)? != 3 {
        return None;
    }
    let level = bits.take(5)? as u8;
    let width_bits = bits.take(4)? + 1;
    let height_bits = bits.take(4)? + 1;
    let width = bits.take(width_bits)? + 1;
    let height = bits.take(height_bits)? + 1;
    if (width, height) != dimensions {
        return None;
    }
    bits.take(3)?; // Superblock size, intra filter and intra edge filter.
    if bits.take(1)? != 0 {
        return None; // Super-resolution changes the canonical render size.
    }
    bits.take(2)?; // Constrained directional enhancement and loop restoration.
    if bits.take(3)? != 1
        || bits.take(24)? != 0x01_0d_01
        || bits.take(1)? != u32::from(color.full_range)
    {
        return None;
    }
    let chroma_position = bits.take(2)? as u8;
    bits.take(1)?; // Separate chroma quantizers.
    if chroma_position == 3 || bits.take(1)? != 0 || bits.take(1)? != 1 {
        return None;
    }
    let remaining = sequence.len() * 8 - bits.offset;
    if remaining > 7 || bits.take(remaining as u32)? != 0 {
        return None;
    }
    Some([0x81, level, 0x0c | chroma_position, 0])
}

pub(super) fn single_frame(
    mut bytes: &[u8],
    dimensions: (u32, u32),
    config: [u8; 4],
    color: Color,
) -> bool {
    let mut first = obu(&mut bytes);
    if matches!(first, Some((2, []))) {
        first = obu(&mut bytes);
    }
    let Some((1, sequence)) = first else {
        return false;
    };
    sequence_header(sequence, dimensions, color) == Some(config)
        && matches!(obu(&mut bytes), Some((6, frame)) if !frame.is_empty())
        && bytes.is_empty()
}
