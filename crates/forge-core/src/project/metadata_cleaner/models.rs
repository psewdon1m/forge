mod alembic;
mod fbx;
mod usd;

use std::ops::Range;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;

use super::{AssetFormat, Cleaned, CleanerMode, Removed, Result, images, malformed, note};

pub(super) fn clean(
    format: AssetFormat,
    name: &str,
    bytes: Vec<u8>,
    mode: CleanerMode,
) -> Result<Cleaned> {
    match format {
        AssetFormat::Obj => obj(&bytes, mode),
        AssetFormat::Fbx => fbx::clean(bytes, mode),
        AssetFormat::Gltf => gltf(&bytes, mode),
        AssetFormat::Glb => glb(&bytes, mode),
        AssetFormat::Usd => usd::clean(name, &bytes, mode),
        AssetFormat::Abc => alembic::clean(bytes),
        AssetFormat::Step => step(&bytes, mode),
        _ => Err(malformed()),
    }
}

fn obj(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let input = std::str::from_utf8(bytes).map_err(|_| malformed())?;
    if input.contains('\0') {
        return Err(malformed());
    }
    let mut out = String::with_capacity(input.len());
    let mut removed = Removed::new();
    let mut scene = false;
    for line in input.split_inclusive('\n') {
        let content = line.trim_start_matches('\u{feff}').trim_start();
        if content.starts_with('#') {
            note(&mut removed, "OBJ comments");
            continue;
        }
        let token = content.split_ascii_whitespace().next().unwrap_or_default();
        scene |= matches!(token, "v" | "o" | "g" | "mtllib");
        if mode.full()
            && matches!(token, "v" | "vn" | "vt" | "f" | "l" | "p" | "s")
            && let Some((data, _)) = line.split_once('#')
        {
            out.push_str(data.trim_end());
            if line.ends_with('\n') {
                out.push('\n');
            }
            note(&mut removed, "OBJ inline comments");
        } else {
            out.push_str(line);
        }
    }
    if !scene {
        return Err(malformed());
    }
    Ok((out.into_bytes(), removed))
}

fn gltf(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let mut root: Value = serde_json::from_slice(bytes).map_err(|_| malformed())?;
    let asset = root
        .get_mut("asset")
        .and_then(Value::as_object_mut)
        .ok_or_else(malformed)?;
    if asset.get("version").and_then(Value::as_str) != Some("2.0") {
        return Err(malformed());
    }
    let mut removed = Removed::new();
    for key in ["copyright", "generator"] {
        if asset.remove(key).is_some() {
            note(&mut removed, format!("glTF asset {key}"));
        }
    }
    strip_gltf(&mut root, &mut removed, mode);
    clean_gltf_images(&mut root, &mut removed, mode)?;
    for field in ["extensionsUsed", "extensionsRequired"] {
        if let Some(extensions) = root.get_mut(field).and_then(Value::as_array_mut) {
            extensions.retain(|name| name.as_str() != Some("KHR_xmp_json_ld"));
        }
    }
    if removed.is_empty() {
        return Ok((bytes.to_vec(), removed));
    }
    Ok((serde_json::to_vec(&root)?, removed))
}

fn clean_gltf_images(root: &mut Value, removed: &mut Removed, mode: CleanerMode) -> Result<()> {
    let Some(items) = root.get_mut("images").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    for item in items {
        let Some((header, content)) = item
            .get("uri")
            .and_then(Value::as_str)
            .and_then(|uri| uri.split_once(','))
        else {
            continue;
        };
        let clean: fn(&[u8], CleanerMode) -> Result<Cleaned> = match header {
            "data:image/png;base64" => images::png,
            "data:image/jpeg;base64" => images::jpeg,
            "data:image/webp;base64" => images::webp,
            _ => continue,
        };
        let image = STANDARD.decode(content).map_err(|_| malformed())?;
        let (encoded, tags) = clean(&image, mode)?;
        if !tags.is_empty() {
            *removed
                .entry("glTF inline texture metadata".into())
                .or_default() += tags.values().sum::<u32>();
            item["uri"] = Value::String(format!("{header},{}", STANDARD.encode(encoded)));
        }
    }
    Ok(())
}

fn strip_gltf(value: &mut Value, removed: &mut Removed, mode: CleanerMode) {
    match value {
        Value::Object(properties) => {
            if properties.remove("extras").is_some() {
                note(removed, "glTF application extras");
            }
            if mode.full() && properties.remove("name").is_some() {
                note(removed, "glTF object names");
            }
            if let Some(extensions) = properties
                .get_mut("extensions")
                .and_then(Value::as_object_mut)
                && extensions.remove("KHR_xmp_json_ld").is_some()
            {
                note(removed, "glTF XMP");
            }
            for (key, value) in properties {
                if !matches!(key.as_str(), "extensions" | "attributes" | "targets") {
                    strip_gltf(value, removed, mode);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_gltf(item, removed, mode);
            }
        }
        _ => {}
    }
}

fn glb(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"glTF\x02\0\0\0") || le32(bytes, 8)? as usize != bytes.len() {
        return Err(malformed());
    }
    let json_size = le32(bytes, 12)? as usize;
    let json_end = 20usize.checked_add(json_size).ok_or_else(malformed)?;
    if !json_size.is_multiple_of(4) || bytes.get(16..20) != Some(b"JSON") {
        return Err(malformed());
    }
    let json = bytes.get(20..json_end).ok_or_else(malformed)?;
    let mut remaining = json_end;
    while remaining < bytes.len() {
        let size = le32(bytes, remaining)? as usize;
        if !size.is_multiple_of(4) || bytes.get(remaining + 4..remaining + 8) == Some(b"JSON") {
            return Err(malformed());
        }
        remaining = remaining.checked_add(8 + size).ok_or_else(malformed)?;
    }
    if remaining != bytes.len() {
        return Err(malformed());
    }
    let (mut scrubbed, removed) = gltf(json, mode)?;
    if removed.is_empty() {
        return Ok((bytes.to_vec(), removed));
    }
    scrubbed.resize(scrubbed.len().next_multiple_of(4), b' ');
    let mut out = bytes[..8].to_vec();
    let size = 20 + scrubbed.len() + bytes.len() - json_end;
    out.extend_from_slice(&(size as u32).to_le_bytes());
    out.extend_from_slice(&(scrubbed.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&scrubbed);
    out.extend_from_slice(&bytes[json_end..]);
    Ok((out, removed))
}

// The STEP header uses quoted strings and nested aggregate parameters.
fn step(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.trim_ascii_start().starts_with(b"ISO-10303-21;") || bytes.contains(&0) {
        return Err(malformed());
    }
    let mut offset = 0;
    let mut header = false;
    let mut schema = false;
    let mut data = false;
    let mut edits = Vec::<(Range<usize>, &[u8])>::new();
    let mut removed = Removed::new();
    while offset < bytes.len() {
        let start = offset;
        match bytes[offset] {
            b'\'' => offset = single_quote(bytes, offset)?,
            b'/' if bytes.get(offset + 1) == Some(&b'*') => {
                let end = bytes[offset + 2..]
                    .windows(2)
                    .position(|pair| pair == b"*/")
                    .ok_or_else(malformed)?;
                offset += 4 + end;
                edits.push((start..offset, b" "));
                note(&mut removed, "STEP comments");
            }
            ch if ch.is_ascii_alphabetic() || ch == b'_' => {
                offset += 1;
                while bytes
                    .get(offset)
                    .is_some_and(|ch| ch.is_ascii_alphanumeric() || *ch == b'_')
                {
                    offset += 1;
                }
                match &bytes[start..offset] {
                    b"HEADER" if !data => header = true,
                    b"ENDSEC" if header => header = false,
                    b"DATA" if !header => data = true,
                    b"FILE_SCHEMA" if header => schema = true,
                    b"FILE_POPULATION" | b"SECTION_LANGUAGE" | b"SECTION_CONTEXT"
                        if header && mode.full() =>
                    {
                        let (_, end) = step_values(bytes, offset)?;
                        let terminator = end
                            + bytes[end..]
                                .iter()
                                .take_while(|byte| byte.is_ascii_whitespace())
                                .count();
                        if bytes.get(terminator) != Some(&b';') {
                            return Err(malformed());
                        }
                        offset = terminator + 1;
                        edits.push((start..offset, b" "));
                        note(&mut removed, "STEP optional header records");
                    }
                    field @ (b"FILE_NAME" | b"FILE_DESCRIPTION") if header => {
                        let (values, end) = step_values(bytes, offset)?;
                        let replacements: &[&[u8]] = if field == b"FILE_NAME" {
                            &[
                                b"'model'",
                                b"'1970-01-01T00:00:00'",
                                b"('')",
                                b"('')",
                                b"''",
                                b"''",
                                b"''",
                            ]
                        } else {
                            &[b"('')"]
                        };
                        if values.len() != if field == b"FILE_NAME" { 7 } else { 2 } {
                            return Err(malformed());
                        }
                        for (range, replacement) in values.into_iter().zip(replacements) {
                            if bytes[range.clone()].trim_ascii() != *replacement {
                                edits.push((range, replacement));
                                note(
                                    &mut removed,
                                    if field == b"FILE_NAME" {
                                        "STEP file identification"
                                    } else {
                                        "STEP description"
                                    },
                                );
                            }
                        }
                        offset = end;
                    }
                    _ => {}
                }
            }
            _ => offset += 1,
        }
    }
    if !schema || !data || !bytes.trim_ascii_end().ends_with(b"END-ISO-10303-21;") {
        return Err(malformed());
    }
    Ok((replace_ranges(bytes, edits), removed))
}

fn single_quote(bytes: &[u8], mut pos: usize) -> Result<usize> {
    pos += 1;
    loop {
        pos += bytes
            .get(pos..)
            .ok_or_else(malformed)?
            .iter()
            .position(|ch| *ch == b'\'')
            .ok_or_else(malformed)?
            + 1;
        if bytes.get(pos) != Some(&b'\'') {
            return Ok(pos);
        }
        pos += 1;
    }
}

fn step_values(bytes: &[u8], start: usize) -> Result<(Vec<Range<usize>>, usize)> {
    let at = start
        + bytes[start..]
            .iter()
            .position(|ch| !ch.is_ascii_whitespace())
            .ok_or_else(malformed)?;
    if bytes[at] != b'(' {
        return Err(malformed());
    }
    let mut pos = at + 1;
    let mut begin = pos;
    let mut depth = 1;
    let mut values = Vec::new();
    while let Some(&ch) = bytes.get(pos) {
        match ch {
            b'\'' => {
                pos = single_quote(bytes, pos)?;
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    values.push(begin..pos);
                    return Ok((values, pos + 1));
                }
            }
            b',' if depth == 1 => {
                if values.len() >= 7 {
                    return Err(malformed());
                }
                values.push(begin..pos);
                begin = pos + 1;
            }
            _ => {}
        }
        pos += 1;
    }
    Err(malformed())
}

fn replace_ranges(input: &[u8], edits: Vec<(Range<usize>, &[u8])>) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut start = 0;
    for (range, replacement) in edits {
        out.extend_from_slice(&input[start..range.start]);
        out.extend_from_slice(replacement);
        start = range.end;
    }
    out.extend_from_slice(&input[start..]);
    out
}

fn le32(bytes: &[u8], at: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(
        bytes
            .get(at..at + 4)
            .ok_or_else(malformed)?
            .try_into()
            .unwrap(),
    ))
}

fn le64(bytes: &[u8], at: usize) -> Result<u64> {
    Ok(u64::from_le_bytes(
        bytes
            .get(at..at + 8)
            .ok_or_else(malformed)?
            .try_into()
            .unwrap(),
    ))
}
