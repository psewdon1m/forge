mod gain_map;

use std::ops::Range;

pub(in crate::project) use gain_map::{declares_gain_map, gain_map};

const MPF: &[u8] = b"MPF\0";
const ISO_GAIN_MAP: &[u8] = b"urn:iso:std:iso:ts:21496:-1\0";

pub(in crate::project) struct Segment<'a> {
    pub code: u8,
    pub span: Range<usize>,
    pub payload: &'a [u8],
    before_scan: bool,
}

impl Segment<'_> {
    fn payload_offset(&self) -> usize {
        self.span.end - self.payload.len()
    }
}

/// Walk a single encoded JPEG, returning the exact end of its EOI marker.
pub(in crate::project) fn scan<'a>(
    bytes: &'a [u8],
    mut visit: impl FnMut(Segment<'a>) -> Option<()>,
) -> Option<usize> {
    let mut rest = bytes.strip_prefix(b"\xff\xd8")?;
    let mut entropy = false;
    let mut saw_scan = false;
    loop {
        if entropy {
            rest = rest.get(rest.iter().position(|&byte| byte == 0xff)?..)?;
        }
        let start = bytes.len() - rest.len();
        rest = rest.strip_prefix(b"\xff")?;
        while let Some(after_fill) = rest.strip_prefix(b"\xff") {
            rest = after_fill;
        }
        let (&code, body) = rest.split_first()?;
        rest = body;
        if entropy && matches!(code, 0 | 0xd0..=0xd7) {
            continue;
        }
        match code {
            0xd9 if saw_scan => return Some(bytes.len() - rest.len()),
            0 | 0xd0..=0xd9 => return None,
            _ => {}
        }
        let length = usize::from(u16::from_be_bytes(rest.get(..2)?.try_into().ok()?));
        let payload = rest.get(2..length)?;
        rest = &rest[length..];
        visit(Segment {
            code,
            span: start..bytes.len() - rest.len(),
            payload,
            before_scan: !saw_scan,
        })?;
        entropy = code == 0xda;
        saw_scan |= entropy;
    }
}

pub(in crate::project) fn is_single(bytes: &[u8]) -> bool {
    scan(bytes, |marker| match marker.code {
        0xe1 if declares_gain_map(marker.payload) => None,
        0xe2 if marker.payload.starts_with(MPF) || marker.payload.starts_with(ISO_GAIN_MAP) => None,
        _ => Some(()),
    }) == Some(bytes.len())
}
