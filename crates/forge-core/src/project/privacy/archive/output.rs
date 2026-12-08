use super::{
    CENTRAL, END, LOCAL, MAX_DEPTH, MAX_ENTRIES, MAX_OUTPUT, Manifest, Record, VerifiedChild,
    allowed, checksum, digest, integer, invalid, name, word,
};
use crate::{AssetFormat, Error, Result};

pub(in crate::project) fn assemble(children: Vec<VerifiedChild>) -> Result<(Vec<u8>, Manifest)> {
    if children.is_empty() || children.len() > MAX_ENTRIES {
        return Err(Error::Limit);
    }
    let count = children.len() as u16;
    let payload = children
        .iter()
        .try_fold(0usize, |sum, child| sum.checked_add(child.bytes.len()))
        .ok_or(Error::Limit)?;
    if payload as u64 > MAX_OUTPUT {
        return Err(Error::Limit);
    }
    let mut locals = Vec::with_capacity(payload);
    let mut directory = Vec::new();
    let mut plan = Vec::with_capacity(children.len());
    for (index, child) in children.into_iter().enumerate() {
        if !allowed(child.format) || (child.format == AssetFormat::Zip) != child.members.is_some() {
            return Err(invalid());
        }
        let name = name(index, child.format);
        let offset = locals.len() as u32;
        let size = child.bytes.len() as u32;
        let crc = checksum(&child.bytes);
        // Version 2.0, stored entries, and the DOS epoch. Both records use the same fields.
        let mut fields = Vec::with_capacity(32);
        fields.extend([20, 0, 0, 0, 0, 0, 0, 0, 33, 0]);
        fields.extend(crc.to_le_bytes());
        fields.extend(size.to_le_bytes());
        fields.extend(size.to_le_bytes());
        fields.extend((name.len() as u16).to_le_bytes());
        fields.extend([0, 0]);
        locals.extend(LOCAL);
        locals.extend(&fields);
        locals.extend(name.as_bytes());
        locals.extend(&child.bytes);
        directory.extend(CENTRAL);
        directory.extend([20, 0]);
        directory.extend(fields);
        directory.extend([0; 10]);
        directory.extend(offset.to_le_bytes());
        directory.extend(name.as_bytes());
        plan.push(Record {
            format: child.format,
            sha256: digest(&child.bytes),
            members: child.members,
        });
    }
    let offset = locals.len() as u32;
    let size = directory.len() as u32;
    locals.extend(directory);
    locals.extend(END);
    locals.extend([0; 4]);
    locals.extend(count.to_le_bytes());
    locals.extend(count.to_le_bytes());
    locals.extend(size.to_le_bytes());
    locals.extend(offset.to_le_bytes());
    locals.extend([0, 0]);
    if locals.len() as u64 > MAX_OUTPUT {
        return Err(Error::Limit);
    }
    Ok((locals, Manifest(plan)))
}

fn matching_signature(format: AssetFormat, bytes: &[u8]) -> bool {
    match format {
        AssetFormat::Png => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        AssetFormat::Pdf => bytes.starts_with(b"%PDF-"),
        AssetFormat::Glb => bytes.starts_with(b"glTF"),
        AssetFormat::Wav => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
        AssetFormat::Mkv => bytes.starts_with(b"\x1a\x45\xdf\xa3"),
        AssetFormat::Zip => bytes.starts_with(LOCAL),
        _ => false,
    }
}

pub(super) fn verify(
    bytes: &[u8],
    manifest: &Manifest,
    depth: usize,
    remaining: &mut usize,
) -> Result<()> {
    let count = manifest.0.len();
    if depth > MAX_DEPTH || count == 0 || count > *remaining || bytes.len() as u64 > MAX_OUTPUT {
        return Err(Error::Limit);
    }
    *remaining -= count;
    let (records, eocd) = bytes
        .split_at_checked(bytes.len().saturating_sub(22))
        .ok_or_else(invalid)?;
    if eocd.len() != 22
        || !eocd.starts_with(END)
        || eocd[4..8] != [0; 4]
        || word(eocd, 8) as usize != count
        || word(eocd, 10) as usize != count
        || word(eocd, 20) != 0
    {
        return Err(invalid());
    }
    let (values, mut table) = records
        .split_at_checked(integer(eocd, 16) as usize)
        .ok_or_else(invalid)?;
    if table.len() != integer(eocd, 12) as usize {
        return Err(invalid());
    }
    let mut files = values;
    for (index, approved) in manifest.0.iter().enumerate() {
        if !allowed(approved.format) {
            return Err(invalid());
        }
        let name = name(index, approved.format);
        let path = name.as_bytes();
        let (central, following) = table
            .split_at_checked(46 + path.len())
            .ok_or_else(invalid)?;
        table = following;
        if !central.starts_with(CENTRAL)
            || word(central, 4) != 20
            || central[6..16] != [20, 0, 0, 0, 0, 0, 0, 0, 33, 0]
            || word(central, 28) as usize != path.len()
            || central[30..42] != [0; 12]
            || &central[46..] != path
            || integer(central, 42) as usize != values.len() - files.len()
        {
            return Err(invalid());
        }
        let (fixed, content) = files
            .split_at_checked(30 + path.len())
            .ok_or_else(invalid)?;
        if !fixed.starts_with(LOCAL) || fixed[4..30] != central[6..32] || &fixed[30..] != path {
            return Err(invalid());
        }
        let size = integer(central, 20);
        if size != integer(central, 24) {
            return Err(invalid());
        }
        let (member, next) = content
            .split_at_checked(size as usize)
            .ok_or_else(invalid)?;
        files = next;
        if checksum(member) != integer(central, 16)
            || digest(member) != approved.sha256
            || !matching_signature(approved.format, member)
        {
            return Err(invalid());
        }
        match (approved.format, &approved.members) {
            (AssetFormat::Zip, Some(child)) => verify(member, child, depth + 1, remaining)?,
            (AssetFormat::Zip, None) | (_, Some(_)) => return Err(invalid()),
            _ => {}
        }
    }
    if !table.is_empty() || !files.is_empty() {
        return Err(invalid());
    }
    Ok(())
}
