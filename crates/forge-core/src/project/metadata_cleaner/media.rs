use std::{fs, path::Path, process::Stdio, time::Duration};

use serde_json::Value;

use super::{AssetFormat, Cleaned, Error, Removed, Result, images, malformed, note};
use crate::local_tool::{Scratch, ToolOutput, executable, run_bounded};

pub(super) fn wav(bytes: &[u8]) -> Result<Cleaned> {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Err(malformed());
    }
    let end = images::declared_riff_end(bytes)?;
    let mut out = bytes[..12].to_vec();
    let mut removed = Removed::new();
    let mut offset = 12;
    let mut format = false;
    let mut samples = false;
    while offset < end {
        let (kind, content, next) = images::riff_chunk(&bytes[..end], offset)?;
        if matches!(kind, b"fmt " | b"fact" | b"data") {
            format |= kind == b"fmt " && content.len() >= 16;
            samples |= kind == b"data";
            images::push_chunk(&mut out, kind, content)?;
        } else {
            note(&mut removed, format!("RIFF {}", code(kind)));
        }
        offset = next;
    }
    if !format || !samples {
        return Err(malformed());
    }
    if end < bytes.len() {
        note(&mut removed, "Data after WAVE container");
    }
    images::finish_riff(&mut out)?;
    Ok((out, removed))
}

fn code(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&c| {
            if c.is_ascii_alphanumeric() || c == b' ' {
                char::from(c)
            } else {
                '?'
            }
        })
        .collect()
}

pub(super) fn flac(bytes: &[u8]) -> Result<Cleaned> {
    if !bytes.starts_with(b"fLaC") {
        return Err(malformed());
    }
    let mut out = b"fLaC".to_vec();
    let mut offset = 4;
    let mut removed = Removed::new();
    loop {
        let head = bytes.get(offset..offset + 4).ok_or_else(malformed)?;
        let kind = head[0] & 0x7f;
        let size =
            (usize::from(head[1]) << 16) | (usize::from(head[2]) << 8) | usize::from(head[3]);
        let end = offset.checked_add(4 + size).ok_or_else(malformed)?;
        let block = bytes.get(offset..end).ok_or_else(malformed)?;
        if offset == 4 {
            if kind != 0 || size != 34 {
                return Err(malformed());
            }
            out.extend_from_slice(block);
            out[4] = 0x80;
        } else {
            if kind == 0 || kind == 127 {
                return Err(malformed());
            }
            note(
                &mut removed,
                match kind {
                    1 => "FLAC padding",
                    2 => "FLAC application",
                    3 => "FLAC seek table",
                    4 => "Vorbis comments",
                    5 => "FLAC cue sheet",
                    6 => "FLAC pictures",
                    _ => "Other FLAC blocks",
                },
            );
        }
        offset = end;
        if head[0] & 0x80 != 0 {
            break;
        }
    }
    if bytes.get(offset) != Some(&0xff)
        || bytes.get(offset + 1).is_none_or(|byte| byte & 0xfe != 0xf8)
    {
        return Err(malformed());
    }
    let end = if bytes.len() > offset + 128 && bytes[bytes.len() - 128..].starts_with(b"TAG") {
        note(&mut removed, "ID3v1");
        bytes.len() - 128
    } else {
        bytes.len()
    };
    out.extend_from_slice(&bytes[offset..end]);
    Ok((out, removed))
}

const DEMUXERS: &str = "mov,matroska,mp3,aac";

fn tool(
    path: &Path,
    scratch: &Scratch,
    input: &Path,
    args: &[&str],
    time: u64,
    limit: u64,
) -> Result<Vec<u8>> {
    let reply = run_bounded(
        path,
        &scratch.directory,
        args,
        Stdio::from(fs::File::open(input)?),
        (Duration::from_secs(time), limit),
        &mut || Ok(()),
    )?;
    match reply {
        ToolOutput::Complete(data) => Ok(data),
        ToolOutput::OutputLimit | ToolOutput::TimedOut => Err(Error::Limit),
        ToolOutput::Failed => Err(malformed()),
    }
}

fn inspect(program: &Path, scratch: &Scratch, path: &Path) -> Result<Value> {
    let data = tool(
        program,
        scratch,
        path,
        &[
            "-v",
            "error",
            "-protocol_whitelist",
            "fd",
            "-format_whitelist",
            DEMUXERS,
            "-show_format",
            "-show_streams",
            "-show_chapters",
            "-of",
            "json",
            "fd:",
        ],
        20,
        1024 * 1024,
    )?;
    serde_json::from_slice(&data).map_err(|_| malformed())
}

fn streams(report: &Value) -> Result<Vec<&Value>> {
    let entries = report
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(malformed)?;
    if entries.len() > 64 {
        return Err(Error::Limit);
    }
    Ok(entries.iter().collect())
}

fn playable(stream: &Value) -> bool {
    matches!(
        stream.get("codec_type").and_then(Value::as_str),
        Some("video" | "audio" | "subtitle")
    ) && stream
        .pointer("/disposition/attached_pic")
        .and_then(Value::as_u64)
        != Some(1)
}

fn expected_variants(kind: AssetFormat) -> (&'static str, &'static str) {
    match kind {
        AssetFormat::Mp3 => ("mp3", "mp3"),
        AssetFormat::Aac => ("aac", "adts"),
        AssetFormat::M4a => ("mov", "ipod"),
        AssetFormat::Mp4 => ("mov", "mp4"),
        AssetFormat::Mov => ("mov", "mov"),
        AssetFormat::Webm => ("webm", "webm"),
        _ => ("matroska", "matroska"),
    }
}

fn known_technical(group: &str) -> bool {
    matches!(
        group.to_ascii_lowercase().as_str(),
        "major_brand"
            | "minor_version"
            | "compatible_brands"
            | "handler_name"
            | "vendor_id"
            | "duration"
            | "language"
            | "encoder"
    )
}

fn verify_tags(before: Option<&Value>, after: Option<&Value>, removed: &mut Removed) -> Result<()> {
    if let Some(after) = after.and_then(Value::as_object) {
        for (key, value) in after {
            let neutral = match key.to_ascii_lowercase().as_str() {
                "handler_name" => matches!(
                    value.as_str(),
                    Some("VideoHandler" | "SoundHandler" | "SubtitleHandler")
                ),
                "language" => matches!(value.as_str(), Some("und" | "")),
                "encoder" => matches!(value.as_str(), Some("Lavf" | "Lavc" | "")),
                _ => known_technical(key),
            };
            if !neutral {
                return Err(Error::Invalid("The media muxer retained removable tags"));
            }
        }
    }
    if let Some(before) = before.and_then(Value::as_object) {
        for (name, value) in before {
            if after.and_then(|after| after.get(name)) != Some(value) {
                let key = if name.len() <= 70
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                {
                    format!("Media tag {name}")
                } else {
                    "Other media tags".into()
                };
                note(removed, key);
            }
        }
    }
    Ok(())
}

pub(super) fn remux(kind: AssetFormat, name: &str, bytes: Vec<u8>) -> Result<Cleaned> {
    let missing = || {
        Error::Link(
            "CLEAN_FORMAT_UNAVAILABLE",
            "FFmpeg and FFprobe are required for this media format",
        )
    };
    let ffmpeg = executable("FORGE_MEDIA_FFMPEG", "ffmpeg").ok_or_else(missing)?;
    let ffprobe = executable("FORGE_METADATA_FFPROBE", "ffprobe").ok_or_else(missing)?;
    let scratch = Scratch::new(name, &bytes)?;
    drop(bytes);
    let original = inspect(&ffprobe, &scratch, &scratch.file)?;
    let (probe_kind, muxer) = expected_variants(kind);
    if !original
        .pointer("/format/format_name")
        .and_then(Value::as_str)
        .is_some_and(|formats| formats.split(',').any(|format| format == probe_kind))
    {
        return Err(malformed());
    }
    let originals = streams(&original)?;
    let expected: Vec<_> = originals
        .iter()
        .copied()
        .filter(|item| playable(item))
        .collect();
    if expected.is_empty() {
        return Err(malformed());
    }
    let mut removed = Removed::new();
    for stream in originals.iter().filter(|stream| !playable(stream)) {
        if stream
            .pointer("/disposition/attached_pic")
            .and_then(Value::as_u64)
            == Some(1)
        {
            note(&mut removed, "Attached cover art");
        } else {
            return Err(Error::Link(
                "CLEAN_FORMAT_UNAVAILABLE",
                "The media contains an attachment or data track with no safe cleaning adapter",
            ));
        }
    }
    let output = scratch.directory.join("cleaned-media.bin");
    let mut owned = vec![
        "-nostdin",
        "-v",
        "error",
        "-n",
        "-xerror",
        "-protocol_whitelist",
        "fd",
        "-format_whitelist",
        DEMUXERS,
        "-fflags",
        "+bitexact",
        "-i",
        "fd:",
        "-map_metadata",
        "-1",
        "-map_metadata:s",
        "-1",
        "-map_chapters",
        "-1",
        "-c",
        "copy",
        "-fflags",
        "+bitexact",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    let mut video = 0;
    for item in &expected {
        let index = item
            .get("index")
            .and_then(Value::as_u64)
            .ok_or_else(malformed)?;
        owned.extend(["-map".into(), format!("0:{index}")]);
        if item.get("codec_type").and_then(Value::as_str) == Some("video") {
            if let Some(filter) = match item.get("codec_name").and_then(Value::as_str) {
                Some("h264") => Some("filter_units=remove_types=6"),
                Some("hevc") => Some("filter_units=remove_types=39|40"),
                _ => None,
            } {
                owned.extend([format!("-bsf:v:{video}"), filter.into()]);
                note(&mut removed, "Video supplemental metadata stream");
            }
            video += 1;
        }
    }
    if kind == AssetFormat::Mp3 {
        owned.extend(["-id3v2_version", "0", "-write_id3v1", "0"].map(str::to_owned));
    }
    owned.extend(["-fs", "134217728", "-f", muxer, "cleaned-media.bin"].map(str::to_owned));
    let args: Vec<_> = owned.iter().map(String::as_str).collect();
    let result = (|| {
        tool(&ffmpeg, &scratch, &scratch.file, &args, 90, 64 * 1024)?;
        let sanitized = inspect(&ffprobe, &scratch, &output)?;
        let after = streams(&sanitized)?;
        let field = |item: &Value, key: &str| item.get(key).cloned();
        if after.len() != expected.len()
            || expected.iter().zip(&after).any(|(a, b)| {
                ["codec_name", "codec_type"]
                    .into_iter()
                    .any(|key| field(a, key) != field(b, key))
            })
        {
            return Err(malformed());
        }
        if sanitized
            .get("chapters")
            .and_then(Value::as_array)
            .is_some_and(|items| !items.is_empty())
        {
            return Err(malformed());
        }
        if let Some(chapters) = original.get("chapters").and_then(Value::as_array) {
            for _ in chapters {
                note(&mut removed, "Chapter metadata");
            }
        }
        verify_tags(
            original.pointer("/format/tags"),
            sanitized.pointer("/format/tags"),
            &mut removed,
        )?;
        for (a, b) in expected.iter().zip(&after) {
            verify_tags(a.get("tags"), b.get("tags"), &mut removed)?;
        }
        let length = fs::metadata(&output)?.len();
        if length >= crate::assets::MAX_FILE_BYTES {
            return Err(Error::Limit);
        }
        // A bounded remux must cover the source duration. MP3/raw AAC probes can differ by a packet.
        let duration = |value: &Value| {
            value
                .pointer("/format/duration")
                .and_then(Value::as_str)
                .and_then(|value| value.parse::<f64>().ok())
        };
        if let (Some(a), Some(b)) = (duration(&original), duration(&sanitized))
            && b + 0.25 < a
        {
            return Err(malformed());
        }
        Ok((fs::read(&output)?, removed))
    })();
    let _ = fs::remove_file(output);
    result
}
