use std::ops::Range;

use super::{Cleaned, CleanerMode, Removed, Result, le32, le64, malformed, note, replace_ranges};
use crate::assets::{FBX_BINARY, is_fbx_header};

#[derive(Clone, Copy)]
enum Field {
    Value,
    Property,
    Timestamp(u32),
}

fn field(name: &[u8], scopes: &[Vec<u8>], mode: CleanerMode) -> Option<Field> {
    let header = scopes.iter().any(|part| part == b"FBXHeaderExtension");
    if (scopes.is_empty() || header) && matches!(name, b"Creator" | b"CreationTime" | b"FileId") {
        return Some(Field::Value);
    }
    if header
        && scopes
            .last()
            .is_some_and(|part| part == b"CreationTimeStamp")
    {
        return Some(Field::Timestamp(match name {
            b"Year" => 1970,
            b"Month" | b"Day" => 1,
            b"Hour" | b"Minute" | b"Second" | b"Millisecond" => 0,
            _ => return None,
        }));
    }
    if scopes
        .iter()
        .any(|name| matches!(name.as_slice(), b"SceneInfo" | b"DocumentInfo"))
    {
        if matches!(name, b"P" | b"Property") {
            return Some(Field::Property);
        }
        if mode.full() && scopes.last().is_some_and(|scope| scope == b"MetaData") {
            return Some(Field::Value);
        }
        if matches!(
            name,
            b"Title"
                | b"Subject"
                | b"Author"
                | b"Keywords"
                | b"Revision"
                | b"Comment"
                | b"Url"
                | b"URL"
                | b"LastSavedUrl"
                | b"OriginalFileName"
                | b"Copyright"
        ) {
            return Some(Field::Value);
        }
    }
    None
}

fn sensitive_property(name: &[u8]) -> bool {
    name.starts_with(b"Original|")
        || name.starts_with(b"LastSaved|")
        || matches!(
            name,
            b"DocumentUrl"
                | b"SrcDocumentUrl"
                | b"LastSavedUrl"
                | b"Title"
                | b"Subject"
                | b"Author"
                | b"Keywords"
                | b"Revision"
                | b"Comment"
                | b"Copyright"
        )
}

pub(super) fn clean(bytes: Vec<u8>, mode: CleanerMode) -> Result<Cleaned> {
    if bytes.starts_with(FBX_BINARY) {
        return Binary::new(bytes, mode)?.run();
    }
    ascii(&bytes, mode)
}

fn string_end(bytes: &[u8], mut at: usize) -> Result<usize> {
    at += 1;
    while let Some(&byte) = bytes.get(at) {
        at += 1;
        if byte == b'"' {
            return Ok(at);
        }
        if byte == b'\\' {
            at += 1;
        }
    }
    Err(malformed())
}

fn ascii(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !is_fbx_header(bytes) || std::str::from_utf8(bytes).is_err() || bytes.contains(&0) {
        return Err(malformed());
    }
    let mut scope = Vec::new();
    let mut pending = Vec::new();
    let mut edits = Vec::<(Range<usize>, &[u8])>::new();
    let mut removed = Removed::new();
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b';' => {
                let end = at
                    + bytes[at..]
                        .iter()
                        .position(|b| *b == b'\n')
                        .unwrap_or(bytes.len() - at);
                edits.push((at..end, b""));
                note(&mut removed, "FBX comments");
                at = end;
            }
            b'"' => at = string_end(bytes, at)?,
            b'{' => {
                if scope.len() == 64 {
                    return Err(malformed());
                }
                scope.push(std::mem::take(&mut pending));
                at += 1;
            }
            b'}' => {
                scope.pop().ok_or_else(malformed)?;
                pending.clear();
                at += 1;
            }
            b if b.is_ascii_alphabetic() => {
                let start = at;
                at += 1;
                while bytes
                    .get(at)
                    .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
                {
                    at += 1;
                }
                let name = &bytes[start..at];
                let colon = at
                    + bytes[at..]
                        .iter()
                        .take_while(|byte| matches!(byte, b' ' | b'\t'))
                        .count();
                if bytes.get(colon) != Some(&b':') {
                    continue;
                }
                pending = name.to_vec();
                at = colon + 1;
                let Some(field) = field(name, &scope, mode) else {
                    continue;
                };
                let value = at
                    + bytes[at..]
                        .iter()
                        .take_while(|ch| matches!(ch, b' ' | b'\t'))
                        .count();
                if let Field::Timestamp(neutral) = field {
                    let end = value
                        + bytes[value..]
                            .iter()
                            .take_while(|ch| ch.is_ascii_digit())
                            .count();
                    if end > value {
                        let replacement: &[u8] = match neutral {
                            1970 => b"1970",
                            1 => b"1",
                            _ => b"0",
                        };
                        if bytes[value..end] != *replacement {
                            edits.push((value..end, replacement));
                            note(&mut removed, "FBX timestamps");
                        }
                        at = end;
                    }
                    continue;
                }
                let mut cursor = value;
                let mut index = 0u8;
                let mut selected = matches!(field, Field::Value);
                while let Some(&ch) = bytes.get(cursor) {
                    if matches!(ch, b'\n' | b'{' | b'}' | b';') {
                        break;
                    }
                    if ch != b'"' {
                        cursor += 1;
                        continue;
                    }
                    let end = string_end(bytes, cursor)?;
                    let text = &bytes[cursor + 1..end - 1];
                    if index == 0 && matches!(field, Field::Property) {
                        selected = mode.full() || sensitive_property(text);
                    }
                    if selected && (matches!(field, Field::Value) || index >= 4) && !text.is_empty()
                    {
                        edits.push((cursor + 1..end - 1, b""));
                        note(&mut removed, "FBX creator and document properties");
                    }
                    cursor = end;
                    index = index.saturating_add(1);
                }
                at = cursor;
            }
            _ => at += 1,
        }
    }
    if !scope.is_empty() {
        return Err(malformed());
    }
    Ok((replace_ranges(bytes, edits), removed))
}

struct Binary {
    bytes: Vec<u8>,
    word: usize,
    scope: Vec<Vec<u8>>,
    removed: Removed,
    mode: CleanerMode,
}

impl Binary {
    fn new(bytes: Vec<u8>, mode: CleanerMode) -> Result<Self> {
        let version = le32(&bytes, FBX_BINARY.len())?;
        if !(6000..8000).contains(&version) {
            return Err(malformed());
        }
        Ok(Self {
            bytes,
            word: if version < 7500 { 4 } else { 8 },
            scope: Vec::new(),
            removed: Removed::new(),
            mode,
        })
    }

    fn word(&self, at: usize) -> Result<usize> {
        let value = if self.word == 4 {
            u64::from(le32(&self.bytes, at)?)
        } else {
            le64(&self.bytes, at)?
        };
        usize::try_from(value).map_err(|_| malformed())
    }

    fn run(mut self) -> Result<Cleaned> {
        let mut at = FBX_BINARY.len() + 4;
        let mut nodes = 0;
        let head = self.word * 3 + 1;
        while at + head <= self.bytes.len() {
            if self.bytes[at..at + head].iter().all(|b| *b == 0) {
                if nodes == 0 {
                    return Err(malformed());
                }
                return Ok((self.bytes, self.removed));
            }
            at = self.node(at, self.bytes.len())?;
            nodes += 1;
        }
        Err(malformed())
    }

    fn node(&mut self, at: usize, limit: usize) -> Result<usize> {
        let header = self.word * 3 + 1;
        let end = self.word(at)?;
        let count = self.word(at + self.word)?;
        let properties = self.word(at + self.word * 2)?;
        let name_start = at + header;
        let name_len = usize::from(*self.bytes.get(name_start - 1).ok_or_else(malformed)?);
        let data = name_start + name_len;
        let stop = data.checked_add(properties).ok_or_else(malformed)?;
        if name_len == 0 || stop > end || end > limit || self.scope.len() == 64 {
            return Err(malformed());
        }
        let name = self.bytes[name_start..data].to_vec();
        if let Some(field) = field(&name, &self.scope, self.mode) {
            self.properties(data, stop, count, field)?;
        }
        self.scope.push(name);
        let mut next = stop;
        while next < end {
            if end - next == header && self.bytes[next..end].iter().all(|b| *b == 0) {
                break;
            }
            next = self.node(next, end)?;
        }
        self.scope.pop();
        Ok(end)
    }

    fn properties(&mut self, mut at: usize, end: usize, count: usize, field: Field) -> Result<()> {
        let mut selected = !matches!(field, Field::Property);
        for index in 0..count {
            let kind = *self.bytes.get(at).ok_or_else(malformed)?;
            at += 1;
            let size = match kind {
                b'B' | b'C' => 1,
                b'Y' => 2,
                b'F' | b'I' => 4,
                b'D' | b'L' => 8,
                b'S' | b'R' => {
                    let size = le32(&self.bytes, at)? as usize;
                    at += 4;
                    size
                }
                b'b' | b'c' | b'd' | b'f' | b'i' | b'l' => {
                    let size = le32(&self.bytes, at + 8)? as usize;
                    at += 12;
                    size
                }
                _ => return Err(malformed()),
            };
            let next = at
                .checked_add(size)
                .filter(|next| *next <= end)
                .ok_or_else(malformed)?;
            let data = &mut self.bytes[at..next];
            if index == 0 && matches!(field, Field::Property) {
                selected = kind == b'S' && (self.mode.full() || sensitive_property(data));
            }
            if selected && (index >= 4 || !matches!(field, Field::Property)) {
                match (kind, field) {
                    (b'I', Field::Timestamp(value)) if data != value.to_le_bytes() => {
                        data.copy_from_slice(&value.to_le_bytes());
                        note(&mut self.removed, "FBX timestamps");
                    }
                    (b'S', _) if data.iter().any(|byte| *byte != b' ') => {
                        data.fill(b' ');
                        note(&mut self.removed, "FBX creator and document properties");
                    }
                    (b'R', Field::Value) if data.iter().any(|byte| *byte != 0) => {
                        data.fill(0);
                        note(&mut self.removed, "FBX file identifiers");
                    }
                    _ => {}
                }
            }
            at = next;
        }
        if at != end {
            return Err(malformed());
        }
        Ok(())
    }
}
