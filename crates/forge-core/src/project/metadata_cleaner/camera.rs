use std::{collections::BTreeMap, fs, path::Path, process::Stdio, time::Duration};

use serde_json::Value;

use super::{
    AssetFormat, Cleaned, CleanerMode, Error, MAX_FILE_BYTES, Removed, Result, malformed, note,
    photo_crop,
};
use crate::local_tool::{Scratch, ToolOutput, executable, run_bounded};

const PRIVATE_TAGS: &[&str] = &[
    "Artist",
    "Author",
    "ApertureValue",
    "BrightnessValue",
    "CameraOwnerName",
    "Comment",
    "Copyright",
    "CreateDate",
    "DateTimeOriginal",
    "DigitalZoomRatio",
    "DocumentName",
    "ExposureCompensation",
    "ExposureMode",
    "ExposureProgram",
    "ExposureTime",
    "FNumber",
    "Flash",
    "FocalLengthIn35mmFormat",
    "FocalLength",
    "HostComputer",
    "ImageDescription",
    "ImageHistory",
    "ISO",
    "LensInfo",
    "LensSerialNumber",
    "ModifyDate",
    "OffsetTime",
    "OffsetTimeOriginal",
    "OffsetTimeDigitized",
    "OwnerName",
    "MeteringMode",
    "ProcessingSoftware",
    "SerialNumber",
    "BodySerialNumber",
    "ImageUniqueID",
    "Software",
    "ShutterSpeedValue",
    "SubSecTime",
    "SubSecTimeOriginal",
    "SubSecTimeDigitized",
    "UserComment",
    "XPAuthor",
    "XPComment",
    "XPKeywords",
    "XPSubject",
    "XPTitle",
];
const PICTURE_TAGS: &[&str] = &[
    "FileType",
    "ImageWidth",
    "ImageHeight",
    "RawImageWidth",
    "RawImageHeight",
    "BitsPerSample",
    "Compression",
    "Orientation",
    "PhotometricInterpretation",
    "SamplesPerPixel",
    "NumberOfImages",
    "ImageSpatialExtent",
    "Rotation",
    "Mirror",
    "AuxiliaryImageType",
    "ImageType",
    "CFARepeatPatternDim",
    "CFAPattern2",
    "DNGVersion",
    "BlackLevel",
    "WhiteLevel",
    "ColorMatrix1",
    "ColorMatrix2",
    "Make",
    "Model",
];
const CAMERA_IDENTITY: &[&str] = &[
    "Make",
    "Model",
    "CameraModelName",
    "CameraType",
    "UniqueCameraModel",
    "LocalizedCameraModel",
    "LensMake",
    "LensModel",
    "LensType",
    "LensID",
    "CameraSerialNumber",
    "LensSerialNumber",
    "InternalSerialNumber",
];

pub(super) type Tags = BTreeMap<String, Value>;

fn tool(program: &Path, scratch: &Scratch, args: &[&str]) -> Result<Vec<u8>> {
    match run_bounded(
        program,
        &scratch.directory,
        args,
        Stdio::null(),
        (Duration::from_secs(35), 3 * 1024 * 1024),
        &mut || Ok(()),
    )? {
        ToolOutput::Complete(output) => Ok(output),
        ToolOutput::OutputLimit | ToolOutput::TimedOut => Err(Error::Limit),
        ToolOutput::Failed => Err(Error::Invalid(
            "ExifTool could not safely read or rewrite this image",
        )),
    }
}

pub(super) fn inspect(
    program: &Path,
    scratch: &Scratch,
    file: &str,
    mode: CleanerMode,
) -> Result<Tags> {
    let mut args = vec![
        "-config".into(),
        String::new(),
        "-G0:1:4".into(),
        "-a".into(),
        "-s".into(),
        "-n".into(),
        "-j".into(),
    ];
    if mode.full() {
        args.push("-u".into());
    } else {
        args.extend([
            "-XMP:all".into(),
            "-IPTC:all".into(),
            "-GPS:all".into(),
            "-ICC_Profile:ProfileDescription".into(),
            "-Keys:all".into(),
            "-ItemList:all".into(),
            "-UserData:all".into(),
        ]);
        args.extend(
            PRIVATE_TAGS
                .iter()
                .chain(PICTURE_TAGS)
                .map(|tag| format!("-{tag}")),
        );
    }
    args.push(file.into());
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    let bytes = tool(program, scratch, &args)?;
    let mut entries = serde_json::from_slice::<Vec<Tags>>(&bytes).map_err(|_| malformed())?;
    let tags = entries.pop().ok_or_else(malformed)?;
    Ok(tags)
}

fn private(format: AssetFormat, key: &str) -> bool {
    let Some((groups, tag)) = key.rsplit_once(':') else {
        return false;
    };
    let group = groups.split(':').next().unwrap_or_default();
    matches!(group, "XMP" | "IPTC")
        || groups.split(':').any(|part| part == "GPS")
        || (group == "EXIF"
            && PRIVATE_TAGS.contains(&tag)
            && !(format == AssetFormat::Raw
                && matches!(
                    tag,
                    "ISO"
                        | "ExposureTime"
                        | "FNumber"
                        | "ApertureValue"
                        | "FocalLength"
                        | "LensInfo"
                )))
        || (format == AssetFormat::Heic
            && groups
                .split(':')
                .any(|part| matches!(part, "Keys" | "ItemList" | "UserData")))
}

fn picture(tags: &Tags) -> Tags {
    tags.iter()
        .filter(|(key, _)| {
            key.rsplit_once(':').is_some_and(|(group, tag)| {
                let primary = group.split(':').next().unwrap_or_default();
                PICTURE_TAGS.contains(&tag)
                    && matches!(
                        primary,
                        "File" | "EXIF" | "QuickTime" | "PNG" | "MakerNotes" | "RAF"
                    )
            })
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn recognized(format: AssetFormat, tags: &Tags) -> bool {
    let kind = file_type(tags);
    match format {
        AssetFormat::Tiff => matches!(kind, "TIFF" | "BTF"),
        AssetFormat::Heic => matches!(kind, "HEIC" | "HEIF"),
        AssetFormat::Raw => matches!(
            kind,
            "3FR"
                | "ARI"
                | "ARW"
                | "CR2"
                | "CR3"
                | "CRW"
                | "DCR"
                | "DCS"
                | "DNG"
                | "ERF"
                | "FFF"
                | "IIQ"
                | "KDC"
                | "MEF"
                | "MOS"
                | "MRW"
                | "NEF"
                | "NRW"
                | "ORF"
                | "PEF"
                | "RAF"
                | "RAW"
                | "RW2"
                | "RWL"
                | "SR2"
                | "SRF"
                | "SRW"
                | "X3F"
        ),
        _ => false,
    }
}

fn file_type(tags: &Tags) -> &str {
    tags.iter()
        .find_map(|(key, tag)| key.ends_with(":FileType").then_some(tag))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn exif_deletions(tags: &Tags, mut remove: impl FnMut(&str, &str) -> bool) -> Vec<String> {
    let mut args = Vec::new();
    for key in tags.keys() {
        let Some((groups, tag)) = key.rsplit_once(':') else {
            continue;
        };
        let mut groups = groups.split(':');
        if groups.next() != Some("EXIF") || !remove(key, tag) {
            continue;
        }
        let directory = groups.next().unwrap_or("EXIF");
        if !directory.is_empty()
            && directory.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && tag.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            let deletion = format!("-{directory}:{tag}=");
            if !args.contains(&deletion) {
                args.push(deletion);
            }
        }
    }
    args
}

pub(super) fn clean(
    format: AssetFormat,
    name: &str,
    source: Vec<u8>,
    mode: CleanerMode,
) -> Result<Cleaned> {
    let program = executable("FORGE_METADATA_EXIFTOOL", "exiftool").ok_or(Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "ExifTool is required for RAW, TIFF and HEIC cleaning",
    ))?;
    let scratch = Scratch::new(name, &source)?;
    let input = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(malformed)?;
    let before = inspect(&program, &scratch, input, mode)?;
    if !recognized(format, &before) {
        return Err(malformed());
    }
    if photo_crop::recipe(&before)?.is_some()
        || format == AssetFormat::Heic && source.windows(8).any(|header| header == b"\0\0\0(clap")
    {
        return Err(photo_crop::unavailable());
    }
    if mode.full() {
        let kind = file_type(&before);
        let mut args = vec![
            "-config",
            "",
            "-overwrite_original",
            "-all=",
            "-Trailer:all=",
        ];
        match kind {
            // These RAW variants require the group itself. Strip writable fields separately.
            "CRW" => args.push("--MakerNotes:all"),
            "X3F" => args.push("--EXIF:all"),
            _ => {}
        }
        args.push(input);
        let result = tool(&program, &scratch, &args);
        clear_backups(&scratch, input);
        result?;
        let mut after = inspect(&program, &scratch, input, mode)?;
        // TIFF metadata in IFD0 can survive ExifTool's group deletion.
        let deletions = exif_deletions(&after, |_, tag| {
            PRIVATE_TAGS.contains(&tag)
                || CAMERA_IDENTITY.contains(&tag)
                || matches!(
                    tag,
                    "Orientation"
                        | "Make"
                        | "Model"
                        | "XResolution"
                        | "YResolution"
                        | "ResolutionUnit"
                        | "ColorSpace"
                        | "LensModel"
                        | "LensMake"
                        | "ImageNumber"
                        | "PageName"
                        | "PageNumber"
                        | "DocumentName"
                )
        });
        if !deletions.is_empty() {
            let mut args = vec!["-config", "", "-overwrite_original"];
            if kind == "X3F" {
                // Some Sigma MakerNotes have offsets ExifTool treats as a minor error.
                args.push("-m");
            }
            args.extend(deletions.iter().map(String::as_str));
            args.push(input);
            let result = tool(&program, &scratch, &args);
            clear_backups(&scratch, input);
            result?;
            after = inspect(&program, &scratch, input, mode)?;
        }
        if !recognized(format, &after) {
            return Err(malformed());
        }
        if after.keys().any(|key| private(format, key)) {
            return Err(Error::Link(
                "CLEAN_FORMAT_UNAVAILABLE",
                "This image variant retained writable metadata after the full rewrite",
            ));
        }
        let mut removed = Removed::new();
        for (key, value) in &before {
            let group = key.split(':').next().unwrap_or_default();
            if !matches!(
                group,
                "ExifTool" | "File" | "System" | "Composite" | "ImageData"
            ) && after.get(key) != Some(value)
            {
                note(&mut removed, format!("{group} metadata"));
            }
        }
        return Ok((read_output(&scratch)?, removed));
    }
    let mut removed = Removed::new();
    for key in before.keys().filter(|key| private(format, key)) {
        let (groups, tag) = key.rsplit_once(':').ok_or_else(malformed)?;
        let family = groups.split(':').next().unwrap_or_default();
        let label = if matches!(family, "XMP" | "IPTC") {
            family.into()
        } else if groups.split(':').any(|part| part == "GPS") {
            "GPS".into()
        } else {
            format!("{family} {tag}")
        };
        note(&mut removed, label);
    }
    if removed.is_empty() {
        return Ok((source, removed));
    }

    let mut args = vec![
        "-config".into(),
        String::new(),
        "-overwrite_original".into(),
        "-XMP:all=".into(),
        "-IPTC:all=".into(),
        "-GPS:all=".into(),
    ];
    args.extend(exif_deletions(&before, |key, _| private(format, key)));
    if format == AssetFormat::Heic {
        args.extend(["-Keys:all=", "-ItemList:all=", "-UserData:all="].map(str::to_owned));
    }
    args.push(input.into());
    let rewrite = tool(
        &program,
        &scratch,
        &args.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    clear_backups(&scratch, input);
    rewrite?;
    let after = inspect(&program, &scratch, input, mode)?;
    if !recognized(format, &after) || picture(&before) != picture(&after) {
        return Err(Error::Invalid(
            "Cleaning changed image, orientation or camera calibration tags",
        ));
    }
    if after.keys().any(|key| private(format, key)) {
        return Err(Error::Link(
            "CLEAN_FORMAT_UNAVAILABLE",
            "This file variant retained targeted metadata after rewriting",
        ));
    }
    Ok((read_output(&scratch)?, removed))
}

fn clear_backups(scratch: &Scratch, input: &str) {
    for suffix in ["_exiftool_tmp", "_original"] {
        let _ = fs::remove_file(scratch.directory.join(format!("{input}{suffix}")));
    }
}

fn read_output(scratch: &Scratch) -> Result<Vec<u8>> {
    if fs::metadata(&scratch.file)?.len() > MAX_FILE_BYTES {
        return Err(Error::Limit);
    }
    Ok(fs::read(&scratch.file)?)
}

pub(super) fn psd(bytes: &[u8], mode: CleanerMode) -> Result<Cleaned> {
    if !bytes.starts_with(b"8BPS\0\x01") || bytes.get(6..12) != Some(&[0; 6]) {
        return Err(malformed());
    }
    if bytes.get(14..22).is_none() || be_size(bytes, 14)? == 0 || be_size(bytes, 18)? == 0 {
        return Err(malformed());
    }
    let resource_len = field_end(bytes, 26)?;
    let resource_end = field_end(bytes, resource_len)?;
    let composite = field_end(bytes, resource_end)?;
    if composite.checked_add(2).is_none_or(|end| end > bytes.len()) {
        return Err(malformed());
    }
    let mut out = bytes[..resource_len + 4].to_vec();
    let mut offset = resource_len + 4;
    let mut removed = Removed::new();
    while offset < resource_end {
        let start = offset;
        if bytes.get(offset..offset + 4) != Some(b"8BIM") {
            return Err(malformed());
        }
        let id = u16::from_be_bytes(
            bytes
                .get(offset + 4..offset + 6)
                .ok_or_else(malformed)?
                .try_into()
                .unwrap(),
        );
        let name = usize::from(*bytes.get(offset + 6).ok_or_else(malformed)?) + 1;
        offset += 6 + name.next_multiple_of(2);
        let data = be_size(bytes, offset)?;
        if id == 1057 && data >= 5 && bytes.get(offset + 8) == Some(&0) {
            return Err(Error::Invalid(
                "The Photoshop document does not contain a verified merged image",
            ));
        }
        offset = offset
            .checked_add(4 + data.next_multiple_of(2))
            .ok_or_else(malformed)?;
        if offset > resource_end {
            return Err(malformed());
        }
        let label = match id {
            1008 | 1020 => "Photoshop captions",
            1028 => "IPTC",
            1033 | 1036 => "Photoshop thumbnails",
            1034 | 1035 | 1054 => "Copyright and URLs",
            1052 | 1061 => "Photoshop identification and digests",
            1058 | 1059 => "EXIF",
            1060 => "XMP",
            1086 | 1087 => "Photoshop autosave and current path",
            _ if mode.full() => "Photoshop image resources",
            _ => {
                out.extend_from_slice(&bytes[start..offset]);
                continue;
            }
        };
        note(&mut removed, label);
    }
    let new_length = u32::try_from(out.len() - resource_len - 4).map_err(|_| malformed())?;
    out[resource_len..resource_len + 4].copy_from_slice(&new_length.to_be_bytes());
    if composite > resource_end + 4 {
        note(
            &mut removed,
            "Photoshop layers and pixels outside the canvas",
        );
    }
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&bytes[composite..]);
    Ok((out, removed))
}

fn be_size(bytes: &[u8], at: usize) -> Result<usize> {
    Ok(u32::from_be_bytes(
        bytes
            .get(at..at + 4)
            .ok_or_else(malformed)?
            .try_into()
            .unwrap(),
    ) as usize)
}

fn field_end(bytes: &[u8], at: usize) -> Result<usize> {
    let end = at
        .checked_add(4 + be_size(bytes, at)?)
        .ok_or_else(malformed)?;
    if end > bytes.len() {
        return Err(malformed());
    }
    Ok(end)
}
