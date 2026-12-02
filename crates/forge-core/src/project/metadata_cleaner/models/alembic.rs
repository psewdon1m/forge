use std::{collections::HashSet, ops::Range};

use super::{Cleaned, Removed, Result, le32, le64, malformed, note};
use crate::Error;

const DATA: u64 = 1 << 63;

pub(super) fn clean(mut bytes: Vec<u8>) -> Result<Cleaned> {
    if bytes.starts_with(b"\x89HDF\r\n\x1a\n") {
        return Err(Error::Link(
            "CLEAN_FORMAT_UNAVAILABLE",
            "Alembic cleaning supports Ogawa archives; the legacy HDF5 layout is unavailable",
        ));
    }
    if !bytes.starts_with(b"Ogawa\xff\0\x01") {
        return Err(malformed());
    }
    let archive = le64(&bytes, 8)?;
    let (root, root_data) = range(&bytes, archive)?;
    if root_data || root.len() < 8 + 6 * 8 {
        return Err(malformed());
    }
    let child = |index: usize| le64(&bytes, root.start + 8 + index * 8);
    let (version, version_data) = range(&bytes, child(0)?)?;
    let (release, release_data) = range(&bytes, child(1)?)?;
    if !version_data
        || !release_data
        || version.len() != 12
        || release.len() != 12
        || le32(&bytes, version.start + 8)? != 0
        || le32(&bytes, release.start + 8)? < 9999
        || child(2)? & DATA != 0
        || [3, 4, 5]
            .into_iter()
            .any(|index| !child(index).is_ok_and(|offset| offset & DATA != 0))
    {
        return Err(malformed());
    }
    let metadata = child(3)?;
    if metadata == DATA {
        return Ok((bytes, Removed::new()));
    }
    let (data, _) = range(&bytes, metadata)?;
    let payload = &bytes[data.start + 8..data.end];
    if payload.len() > 1024 * 1024 || payload.contains(&0) || !payload.contains(&b'=') {
        return Err(malformed());
    }
    let mut removed = Removed::new();
    for entry in payload
        .split(|ch| *ch == b';')
        .filter(|entry| entry.contains(&b'='))
    {
        if !entry.is_empty() {
            note(&mut removed, "Alembic archive metadata");
        }
    }
    // Replacing the archive reference is safe only if no scene record shares these bytes.
    let reference = root.start + 8 + 3 * 8;
    let mut visited = HashSet::new();
    check(&bytes, archive, 0, reference, &data, &mut visited)?;
    bytes[reference..reference + 8].copy_from_slice(&DATA.to_le_bytes());
    bytes[data].fill(0);
    Ok((bytes, removed))
}

fn range(bytes: &[u8], pointer: u64) -> Result<(Range<usize>, bool)> {
    let data = pointer & DATA != 0;
    let start = usize::try_from(pointer & !DATA).map_err(|_| malformed())?;
    if start < 16 || start > bytes.len().saturating_sub(8) {
        return Err(malformed());
    }
    let count = usize::try_from(le64(bytes, start)?).map_err(|_| malformed())?;
    let size = count
        .checked_mul(if data { 1 } else { 8 })
        .ok_or_else(malformed)?;
    let end = start
        .checked_add(8)
        .and_then(|start| start.checked_add(size))
        .filter(|&end| end <= bytes.len())
        .ok_or_else(malformed)?;
    Ok((start..end, data))
}

fn check(
    bytes: &[u8],
    pointer: u64,
    depth: usize,
    skip: usize,
    metadata: &Range<usize>,
    visited: &mut HashSet<u64>,
) -> Result<()> {
    if matches!(pointer, 0 | DATA) || !visited.insert(pointer) {
        return Ok(());
    }
    if depth == 128 || visited.len() > 1_000_000 {
        return Err(Error::Limit);
    }
    let (record, data) = range(bytes, pointer)?;
    if record.start < metadata.end && record.end > metadata.start {
        return Err(malformed());
    }
    if !data {
        for at in (record.start + 8..record.end)
            .step_by(8)
            .filter(|&at| at != skip)
        {
            check(bytes, le64(bytes, at)?, depth + 1, skip, metadata, visited)?;
        }
    }
    Ok(())
}
