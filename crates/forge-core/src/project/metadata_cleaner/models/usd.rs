use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read, Write},
    ops::Range,
    path::Path,
    process::Stdio,
    time::Duration,
};

use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{AssetFormat, Cleaned, CleanerMode, Removed, Result, malformed, note, replace_ranges};
use crate::{
    Error,
    assets::MAX_FILE_BYTES,
    local_tool::{Scratch, ToolOutput, executable, run_bounded},
    project::metadata_cleaner::images,
};

pub(super) fn clean(name: &str, bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .ok_or_else(malformed)?;
    if ext.eq_ignore_ascii_case("usdz") && bytes.starts_with(b"PK\x03\x04") {
        return package(bytes, mode);
    }
    if bytes.starts_with(b"#usda ")
        && ["usd", "usda"]
            .iter()
            .any(|kind| ext.eq_ignore_ascii_case(kind))
    {
        return ascii(bytes, mode);
    }
    if bytes.starts_with(b"PXR-USDC")
        && ["usd", "usdc"]
            .iter()
            .any(|kind| ext.eq_ignore_ascii_case(kind))
    {
        return binary(bytes, mode);
    }
    Err(malformed())
}

fn ascii(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"#usda 1.0") || std::str::from_utf8(bytes).is_err() || bytes.contains(&0)
    {
        return Err(malformed());
    }
    let mut at = bytes
        .iter()
        .position(|&byte| byte == b'\n')
        .unwrap_or(bytes.len());
    if !bytes[..at].trim_ascii_end().ends_with(b"1.0") {
        return Err(malformed());
    }
    let layer = next_token(bytes, at)?;
    let layer_comment = if bytes.get(layer) == Some(&b'(') {
        Some(next_token(bytes, layer + 1)?)
    } else {
        None
    };
    let mut scope = Vec::new();
    let mut edits = Vec::<(Range<usize>, &[u8])>::new();
    let mut removed = Removed::new();
    while let Some(&ch) = bytes.get(at) {
        if let Some(end) = comment(bytes, at)? {
            edits.push((at..end, b" "));
            note(&mut removed, "USD comments");
            at = end;
            continue;
        }
        match ch {
            b'"' | b'\'' | b'@' | b'<' => {
                let end = quoted(bytes, at)?;
                if Some(at) == layer_comment && matches!(ch, b'"' | b'\'') {
                    edits.push((at..end, b" "));
                    note(&mut removed, "USD authored comments");
                }
                at = end;
            }
            b'(' | b'{' | b'[' => {
                if scope.len() == 128 {
                    return Err(Error::Limit);
                }
                scope.push(ch);
                at += 1;
            }
            b')' | b'}' | b']' => {
                if scope.pop() != Some(opening(ch)) {
                    return Err(malformed());
                }
                at += 1;
            }
            b if b.is_ascii_alphabetic() || b == b'_' => {
                let start = at;
                while bytes
                    .get(at)
                    .is_some_and(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b':'))
                {
                    at += 1;
                }
                if scope.last() != Some(&b'(') {
                    continue;
                }
                let field = match &bytes[start..at] {
                    b"doc" | b"documentation" => "USD documentation",
                    b"comment" => "USD authored comments",
                    b"customLayerData" | b"customData" => "USD custom metadata",
                    b"assetInfo" => "USD asset provenance",
                    b"displayName" | b"displayGroup" if mode.full() => "USD display labels",
                    _ => continue,
                };
                let eq = next_token(bytes, at)?;
                if bytes.get(eq) != Some(&b'=') {
                    continue;
                }
                let first = next_token(bytes, eq + 1)?;
                let end = value_end(bytes, first)?;
                let separator = end
                    + bytes[end..]
                        .iter()
                        .take_while(|ch| **ch == b' ' || **ch == b'\t')
                        .count();
                at = if matches!(bytes.get(separator), Some(b';' | b',')) {
                    separator + 1
                } else {
                    end
                };
                edits.push((start..at, b" "));
                note(&mut removed, field);
            }
            _ => at += 1,
        }
    }
    if !scope.is_empty() {
        return Err(malformed());
    }
    Ok((replace_ranges(bytes, edits), removed))
}

fn opening(close: u8) -> u8 {
    match close {
        b')' => b'(',
        b'}' => b'{',
        _ => b'[',
    }
}

fn comment(bytes: &[u8], at: usize) -> Result<Option<usize>> {
    let input = &bytes[at..];
    if input.starts_with(b"#") || input.starts_with(b"//") {
        return Ok(Some(
            at + input
                .iter()
                .position(|&ch| ch == b'\n')
                .unwrap_or(input.len()),
        ));
    }
    if input.starts_with(b"/*") {
        return Ok(Some(
            at + 4
                + input[2..]
                    .windows(2)
                    .position(|pair| pair == b"*/")
                    .ok_or_else(malformed)?,
        ));
    }
    Ok(None)
}

fn next_token(bytes: &[u8], mut at: usize) -> Result<usize> {
    while let Some(ch) = bytes.get(at) {
        if ch.is_ascii_whitespace() {
            at += 1;
        } else if let Some(end) = comment(bytes, at)? {
            at = end;
        } else {
            break;
        }
    }
    Ok(at)
}

fn quoted(bytes: &[u8], start: usize) -> Result<usize> {
    let mark = bytes[start];
    if mark == b'<' {
        return bytes[start + 1..]
            .iter()
            .position(|&byte| byte == b'>')
            .map(|pos| start + pos + 2)
            .ok_or_else(malformed);
    }
    let triple = bytes
        .get(start..start + 3)
        .is_some_and(|delimiter| delimiter == [mark; 3]);
    let span = if triple { 3 } else { 1 };
    let mut at = start + span;
    while let Some(&ch) = bytes.get(at) {
        if ch == mark
            && (!triple
                || bytes
                    .get(at..at + 3)
                    .is_some_and(|delimiter| delimiter == [mark; 3]))
        {
            return Ok(at + span);
        }
        at += if ch == b'\\' { 2 } else { 1 };
    }
    Err(malformed())
}

fn value_end(bytes: &[u8], start: usize) -> Result<usize> {
    let begin = *bytes.get(start).ok_or_else(malformed)?;
    if matches!(begin, b'"' | b'\'' | b'@') {
        return quoted(bytes, start);
    }
    if !matches!(begin, b'{' | b'[' | b'(') {
        return Err(malformed());
    }
    let mut stack = vec![begin];
    let mut at = start + 1;
    while let Some(&ch) = bytes.get(at) {
        if let Some(end) = comment(bytes, at)? {
            at = end;
            continue;
        }
        match ch {
            b'"' | b'\'' | b'@' | b'<' => {
                at = quoted(bytes, at)?;
                continue;
            }
            b'(' | b'{' | b'[' => {
                if stack.len() == 128 {
                    return Err(Error::Limit);
                }
                stack.push(ch);
            }
            b')' | b'}' | b']' => {
                if stack.pop() != Some(opening(ch)) {
                    return Err(malformed());
                }
                if stack.is_empty() {
                    return Ok(at + 1);
                }
            }
            _ => {}
        }
        at += 1;
    }
    Err(malformed())
}

const PY_LAYER_COPY: &str = r#"
import os, sys
os.environ["PXR_WORK_THREAD_LIMIT"] = "1"
os.environ.setdefault("PATH", os.path.join(os.environ["SystemRoot"], "System32") if os.name == "nt" else os.defpath)
from pxr import Sdf
layer = Sdf.Layer.FindOrOpen(sys.argv[1])
if not layer or not layer.Export(sys.argv[2]):
    raise RuntimeError("USD layer could not be exported")
"#;

fn convert(scratch: &Scratch, input: &str, output: &str) -> Result<Vec<u8>> {
    let (program, args) = if let Some(program) = executable("FORGE_METADATA_USDCAT", "usdcat") {
        (program, vec![input, "-o", output])
    } else if let Some(python) = executable("FORGE_METADATA_USD_PYTHON", "usd-python") {
        (python, vec!["-I", "-c", PY_LAYER_COPY, input, output])
    } else {
        return Err(Error::Link(
            "OPENUSD_COMPONENT_REQUIRED",
            "Install Binary USD support in Settings → Components to clean binary USD layers",
        ));
    };
    match run_bounded(
        &program,
        &scratch.directory,
        &args,
        Stdio::null(),
        (Duration::from_secs(30), 24 * 1024),
        &mut || Ok(()),
    )? {
        ToolOutput::Complete(_) => {}
        ToolOutput::OutputLimit | ToolOutput::TimedOut => return Err(Error::Limit),
        ToolOutput::Failed => {
            return Err(Error::Invalid(match input {
                "input.usdc" => "OpenUSD could not read the source binary layer",
                "cleaned.usda" => "OpenUSD could not export the cleaned binary layer",
                _ => "OpenUSD could not reopen the cleaned binary layer",
            }));
        }
    }
    let path = scratch.directory.join(output);
    if fs::metadata(&path)?.len() > MAX_FILE_BYTES {
        return Err(Error::Limit);
    }
    Ok(fs::read(path)?)
}

fn binary(input: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let scratch = Scratch::new("layer.usdc", input)?;
    let result = (|| {
        let ascii_layer = convert(&scratch, "input.usdc", "source.usda")?;
        let (layer, removed) = ascii(&ascii_layer, mode)?;
        if removed.is_empty() {
            return Ok((input.to_vec(), removed));
        }
        fs::write(scratch.directory.join("cleaned.usda"), layer)?;
        let cleaned = convert(&scratch, "cleaned.usda", "cleaned.usdc")?;
        if !cleaned.starts_with(b"PXR-USDC") {
            return Err(malformed());
        }
        let verify = convert(&scratch, "cleaned.usdc", "verified.usda")?;
        if !ascii(&verify, mode)?.1.is_empty() {
            return Err(malformed());
        }
        Ok((cleaned, removed))
    })();
    for name in [
        "source.usda",
        "cleaned.usda",
        "cleaned.usdc",
        "verified.usda",
    ] {
        let _ = fs::remove_file(scratch.directory.join(name));
    }
    result
}

fn package(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| malformed())?;
    if zip.is_empty() || zip.len() > 4096 {
        return Err(malformed());
    }
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let mut removed = Removed::new();
    if !zip.comment().is_empty() {
        note(&mut removed, "USDZ archive comment");
    }
    let mut seen = HashSet::new();
    let mut budget = MAX_FILE_BYTES;
    for index in 0..zip.len() {
        let mut file = zip.by_index(index).map_err(|_| malformed())?;
        let name = file.name().map_err(|_| malformed())?.into_owned();
        if file.enclosed_name().is_none()
            || file.is_dir()
            || file.is_symlink()
            || file.encrypted()
            || name.contains(['\\', ':'])
            || !seen.insert(name.to_ascii_lowercase())
        {
            return Err(malformed());
        }
        if file.size() > budget {
            return Err(Error::Limit);
        }
        if !file.comment().is_empty() {
            note(&mut removed, "USDZ member comments");
        }
        if file
            .last_modified()
            .is_some_and(|time| time != zip::DateTime::default())
        {
            note(&mut removed, "USDZ member timestamps");
        }
        let mut content = Vec::new();
        let size = file.size();
        (&mut file).take(size + 1).read_to_end(&mut content)?;
        if content.len() as u64 != size {
            return Err(malformed());
        }
        budget -= size;
        let format = AssetFormat::from_path(Path::new(&name)).ok();
        if index == 0 && format != Some(AssetFormat::Usd) {
            return Err(malformed());
        }
        let cleaned = match format {
            Some(AssetFormat::Usd) if content.starts_with(b"#usda ") => {
                Some(ascii(&content, mode)?)
            }
            Some(AssetFormat::Usd) if content.starts_with(b"PXR-USDC") => {
                Some(binary(&content, mode)?)
            }
            Some(AssetFormat::Usd) => return Err(malformed()),
            Some(AssetFormat::Jpeg) => Some(images::jpeg(&content, mode)?),
            Some(AssetFormat::Png) => Some(images::png(&content, mode)?),
            Some(AssetFormat::Webp) => Some(images::webp(&content, mode)?),
            _ => None,
        };
        let data = if let Some((cleaned, tags)) = cleaned {
            for (tag, count) in tags {
                *removed.entry(tag).or_default() += count;
            }
            cleaned
        } else {
            content
        };
        out.start_file(
            name,
            SimpleFileOptions::default()
                .compression_method(CompressionMethod::Stored)
                .with_alignment(64),
        )
        .map_err(|_| malformed())?;
        out.write_all(&data)?;
    }
    Ok((out.finish().map_err(|_| malformed())?.into_inner(), removed))
}
