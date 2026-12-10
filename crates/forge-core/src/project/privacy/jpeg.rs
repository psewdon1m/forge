mod gain_map;

use std::ops::Range;

use crate::project::{Error, Result};

pub(in crate::project) use gain_map::{declares_gain_map, gain_map};

const MPF: &[u8] = b"MPF\0";
const ISO_GAIN_MAP: &[u8] = b"urn:iso:std:iso:ts:21496:-1\0";
const ICC: &[u8] = b"ICC_PROFILE\0";
const MAX_ICC_BYTES: usize = 1024 * 1024;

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

pub(in crate::project) fn rgb_icc_profile(bytes: &[u8]) -> Result<Option<Vec<u8>>> {
    let mut chunks = [None; u8::MAX as usize];
    let mut expected = None;
    let mut profile_size = 0;
    let mut components = None;
    let end = scan(bytes, |segment| {
        if matches!(segment.code, 0xc0..=0xc2) {
            let channels = *segment.payload.get(5)?;
            if components.replace(channels).is_some() {
                return None;
            }
        }
        if segment.code != 0xe2 {
            return Some(());
        }
        let Some(data) = segment.payload.strip_prefix(ICC) else {
            return Some(());
        };
        let (&number, remaining) = data.split_first()?;
        let (&count, payload) = remaining.split_first()?;
        if !segment.before_scan
            || number == 0
            || number > count
            || payload.is_empty()
            || expected.is_some_and(|previous| previous != count)
        {
            return None;
        }
        let slot = &mut chunks[usize::from(number - 1)];
        if slot.replace(payload).is_some() {
            return None;
        }
        expected = Some(count);
        profile_size += payload.len();
        (profile_size <= MAX_ICC_BYTES).then_some(())
    });
    if profile_size > MAX_ICC_BYTES {
        return Err(Error::Limit);
    }
    if end != Some(bytes.len()) {
        return Err(Error::AssetIntegrity);
    }
    let Some(count) = expected else {
        return Ok(None);
    };
    if components != Some(3) {
        return Err(Error::AssetIntegrity);
    }
    let mut profile = Vec::with_capacity(profile_size);
    for part in &chunks[..usize::from(count)] {
        profile.extend_from_slice(part.ok_or(Error::AssetIntegrity)?);
    }
    if profile.len() < 132
        || u32::from_be_bytes(profile[..4].try_into().unwrap()) as usize != profile.len()
        || &profile[16..20] != b"RGB "
        || &profile[36..40] != b"acsp"
    {
        return Err(Error::AssetIntegrity);
    }
    Ok(Some(profile))
}
