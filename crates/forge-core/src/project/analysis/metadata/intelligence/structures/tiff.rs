use std::collections::BTreeSet;

use serde_json::json;

use super::{Intelligence, StructureIssue, le};

const MAX_DIRECTORIES: usize = 32;
const MAX_ENTRIES: usize = 512;

#[derive(Clone, Copy)]
struct Layout {
    little_endian: bool,
    wide: bool,
}

impl Layout {
    fn header(bytes: &[u8]) -> Option<(Self, usize)> {
        let wide = match bytes.get(..4)? {
            b"II*\0" | b"MM\0*" => false,
            b"II+\0" | b"MM\0+" => true,
            _ => return None,
        };
        let layout = Self {
            little_endian: bytes.starts_with(b"II"),
            wide,
        };
        if wide && (layout.number(bytes, 4, 2)? != 8 || layout.number(bytes, 6, 2)? != 0) {
            return None;
        }
        let width = layout.offset_width();
        Some((layout, layout.number(bytes, width, width)?))
    }

    fn offset_width(self) -> usize {
        if self.wide { 8 } else { 4 }
    }

    fn number(self, bytes: &[u8], offset: usize, width: usize) -> Option<usize> {
        let value = match (self.little_endian, width) {
            (true, 2) => u64::from(u16::from_le_bytes(le(bytes, offset)?)),
            (false, 2) => u64::from(u16::from_be_bytes(le(bytes, offset)?)),
            (true, 4) => u64::from(u32::from_le_bytes(le(bytes, offset)?)),
            (false, 4) => u64::from(u32::from_be_bytes(le(bytes, offset)?)),
            (true, 8) => u64::from_le_bytes(le(bytes, offset)?),
            (false, 8) => u64::from_be_bytes(le(bytes, offset)?),
            _ => return None,
        };
        usize::try_from(value).ok()
    }
}

struct Inventory<'a> {
    report: &'a mut Intelligence,
    file: &'a str,
    bytes: &'a [u8],
    layout: Layout,
    active: BTreeSet<usize>,
    visited: BTreeSet<usize>,
}

impl Inventory<'_> {
    fn directory(&mut self, offset: usize) -> Result<(), StructureIssue> {
        if self.active.contains(&offset) {
            return Err(StructureIssue::TiffIfdCycle);
        }
        if offset < 2 * self.layout.offset_width() || offset >= self.bytes.len() {
            return Err(StructureIssue::TiffIfdOffsetInvalid);
        }
        if self.visited.contains(&offset) {
            return Ok(());
        }
        if self.visited.len() == MAX_DIRECTORIES {
            return Err(StructureIssue::TiffIfdCountLimit);
        }
        let bytes = self.bytes;
        let directory = &bytes[offset..];
        let width = self.layout.offset_width();
        let count_width = if self.layout.wide { 8 } else { 2 };
        let entry_width = 4 + 2 * width;
        let entries = self
            .layout
            .number(directory, 0, count_width)
            .ok_or(StructureIssue::TiffIfdTableTruncated)?;
        if entries == 0 {
            return Err(StructureIssue::TiffIfdEmpty);
        }
        let entries_end = entries
            .checked_mul(entry_width)
            .and_then(|length| length.checked_add(count_width))
            .filter(|&end| end <= directory.len())
            .ok_or(StructureIssue::TiffIfdTableTruncated)?;
        let next = self
            .layout
            .number(directory, entries_end, width)
            .ok_or(StructureIssue::TiffIfdTableTruncated)?;
        if entries > MAX_ENTRIES {
            return Err(StructureIssue::TiffIfdEntryLimit);
        }
        if !self.report.block(
            self.file,
            "TIFF image file directory",
            offset,
            entries_end + width,
        ) {
            return Err(StructureIssue::StructureBlockLimit);
        }
        self.visited.insert(offset);
        self.active.insert(offset);
        for entry in directory[count_width..entries_end].chunks_exact(entry_width) {
            let tag = self
                .layout
                .number(entry, 0, 2)
                .ok_or(StructureIssue::TiffIfdTableTruncated)?;
            if matches!(tag, 330 | 34665 | 34853 | 40965) {
                self.references(entry, tag == 330)?;
            }
        }
        if next != 0 {
            self.directory(next)?;
        }
        self.active.remove(&offset);
        Ok(())
    }

    fn references(&mut self, entry: &[u8], array: bool) -> Result<(), StructureIssue> {
        let offset_width = self.layout.offset_width();
        let pointer_width = match self.layout.number(entry, 2, 2) {
            Some(4 | 13) => 4,
            Some(16 | 18) if self.layout.wide => 8,
            _ => return Err(StructureIssue::TiffIfdReferenceInvalid),
        };
        let count = self
            .layout
            .number(entry, 4, offset_width)
            .ok_or(StructureIssue::TiffIfdReferenceInvalid)?;
        if count == 0 || (!array && count != 1) {
            return Err(StructureIssue::TiffIfdReferenceInvalid);
        }
        if count > MAX_DIRECTORIES {
            return Err(StructureIssue::TiffIfdCountLimit);
        }
        let field = &entry[4 + offset_width..];
        let length = count * pointer_width;
        let bytes = self.bytes;
        let offsets = if length <= field.len() {
            &field[..length]
        } else {
            let start = self
                .layout
                .number(field, 0, offset_width)
                .ok_or(StructureIssue::TiffIfdReferenceInvalid)?;
            if start < 2 * offset_width {
                return Err(StructureIssue::TiffIfdReferenceInvalid);
            }
            bytes
                .get(start..)
                .and_then(|view| view.get(..length))
                .ok_or(StructureIssue::TiffIfdReferenceInvalid)?
        };
        for pointer in offsets.chunks_exact(pointer_width) {
            self.directory(
                self.layout
                    .number(pointer, 0, pointer_width)
                    .ok_or(StructureIssue::TiffIfdReferenceInvalid)?,
            )?;
        }
        Ok(())
    }
}

pub(super) fn inspect(
    report: &mut Intelligence,
    file: &str,
    bytes: &[u8],
) -> Result<(), StructureIssue> {
    let Some((layout, root)) = Layout::header(bytes) else {
        return Err(StructureIssue::TiffHeaderInvalid);
    };
    report.fact(
        file,
        "TIFF",
        "Directory format",
        json!(if layout.wide { "BigTIFF" } else { "TIFF" }),
    );
    let mut inventory = Inventory {
        report,
        file,
        bytes,
        layout,
        active: BTreeSet::new(),
        visited: BTreeSet::new(),
    };
    let result = inventory.directory(root);
    inventory.report.metric(
        file,
        "TIFF",
        "Image file directories inspected",
        json!(inventory.visited.len()),
    );
    result
}
