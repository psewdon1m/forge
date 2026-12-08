use std::{fs::File, process::Stdio, time::Duration};

use serde_json::Value;
use sha2::{Digest, Sha512};

use super::intelligence::{self, Intelligence};
use super::protected;
use super::tools::ReaderIssue;
use super::{semantic::copy_verified_media, *};
use crate::local_tool::{Scratch, ToolOutput, run_bounded};

const ALGORITHM: &str = "forge.metadata.deep.v20";
const TOOL_LIMIT: u64 = 2 * 1024 * 1024;
const TOOL_DEADLINE: Duration = Duration::from_secs(12);
const MAX_CACHED_BYTES: usize = 4_195_328;
const MAX_TAG_KEY: usize = 512;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepReport {
    algorithm: String,
    result_id: Uuid,
    source_version_id: Uuid,
    file_sha256: Option<String>,
    extractors: Vec<Extraction>,
    structure: Intelligence,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Extraction {
    tool: String,
    pub(super) status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<ReaderIssue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) tags: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    protected_path_tags: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Complete,
    NotApplicable,
    Unavailable,
    InputLimit,
    OutputLimit,
    TimedOut,
    Error,
}

impl Status {
    pub(super) fn reason(&self) -> Option<ReaderIssue> {
        match self {
            Self::Unavailable => Some(ReaderIssue::ToolMissing),
            Self::InputLimit => Some(ReaderIssue::InputLimit),
            Self::OutputLimit => Some(ReaderIssue::OutputLimit),
            Self::TimedOut => Some(ReaderIssue::TimedOut),
            Self::Error => Some(ReaderIssue::ReaderFailed),
            Self::Complete | Self::NotApplicable => None,
        }
    }
}

impl Extraction {
    fn new(tool: &str, status: Status) -> Self {
        Self {
            tool: tool.into(),
            reason: status.reason(),
            status,
            version: None,
            tags: None,
            protected_path_tags: Vec::new(),
        }
    }

    fn output(tool: &str, output: ToolOutput, parse: impl FnOnce(Value) -> Option<Value>) -> Self {
        let (status, tags) = match output {
            ToolOutput::Complete(bytes) => {
                match serde_json::from_slice(&bytes).ok().and_then(parse) {
                    Some(data) => (Status::Complete, Some(data)),
                    None => (Status::Error, None),
                }
            }
            ToolOutput::OutputLimit => (Status::OutputLimit, None),
            ToolOutput::TimedOut => (Status::TimedOut, None),
            ToolOutput::Failed => (Status::Error, None),
        };
        let mut extraction = Self::new(tool, status);
        extraction.tags = tags.map(|mut data| {
            extraction.version = if tool == "ExifTool" {
                data.as_object().and_then(|tags| {
                    tags.iter()
                        .find(|(key, _)| key.ends_with(":ExifToolVersion"))
                        .map(|(_, version)| version.to_string())
                })
            } else {
                data.pointer("/program_version/version")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            };
            remove_location(&mut data);
            data
        });
        extraction
    }

    fn protect_paths(&mut self) {
        let Some(tags) = self.tags.as_mut().and_then(Value::as_object_mut) else {
            return;
        };
        tags.retain(|key, value| {
            if protected::is_path(key) {
                return false;
            }
            if protected::hide_value(value).is_some() && key.len() <= MAX_TAG_KEY {
                self.protected_path_tags.push(key.clone());
            }
            true
        });
    }
}

pub(super) fn verified_bytes(
    project: &Project,
    file: &mut SourceFile,
) -> Result<(Vec<u8>, String)> {
    let (bytes, identity) =
        SourceSnapshot::read(project, file, MAX_FILE_BYTES, || Ok(()))?.into_parts();
    Ok((bytes, identity.sha256))
}

fn prepare(project: &Project, file: &mut SourceFile) -> Result<(Scratch, Vec<u8>, String)> {
    if file.bytes() <= MAX_FILE_BYTES {
        let (bytes, sha256) = verified_bytes(project, file)?;
        return Ok((Scratch::new(file.name(), &bytes)?, bytes, sha256));
    }
    let scratch = Scratch::new(file.name(), &[])?;
    let sha256 = copy_verified_media(project, file, &mut File::create(&scratch.file)?, || Ok(()))?;
    let mut header = Vec::new();
    File::open(&scratch.file)?
        .take(HEADER_LIMIT as u64)
        .read_to_end(&mut header)?;
    Ok((scratch, header, sha256))
}

fn filesystem(project: &Project, file: &SourceFile, structure: &mut Intelligence) {
    #[cfg(windows)]
    {
        let facts = file
            .open_for_inspection(project)
            .ok()
            .and_then(|(_, handle)| windows::file_facts(&handle));
        let status = if let Some(facts) = facts {
            for (property, value) in facts {
                structure.host_fact("root", "Windows filesystem", property, value);
            }
            intelligence::Status::Complete
        } else {
            intelligence::Status::Unavailable
        };
        structure.coverage("root", "Windows filesystem", status);
    }
    #[cfg(not(windows))]
    let _ = (project, file, structure);
}

impl Project {
    pub fn metadata_deep(&self, target: Uuid, result: Uuid, version: Uuid) -> Result<DeepReport> {
        let saved = self.current_metadata_file(target, result, version)?;
        let mut file = saved.asset.clone();
        let mut structure = Intelligence::new();
        let large = file.bytes() > MAX_FILE_BYTES;
        let (scratch, bytes, sha256) = prepare(self, &mut file)?;
        let tools = Tools::detect();
        let key = digest(&encode(&(
            ALGORITHM,
            result,
            version,
            &sha256,
            tools.stamp(),
        ))?);
        let cached = self
            .connection
            .query_row(
                "SELECT result FROM metadata_deep_cache WHERE cache_key = ?1",
                [&key],
                |row| row.get::<_, Vec<u8>>(0),
            )
            .optional()?;
        if let Some(cached) = cached {
            let mut report: DeepReport = serde_json::from_slice(&cached)?;
            filesystem(self, &file, &mut report.structure);
            return Ok(report);
        }
        let format = details::detect(&bytes[..bytes.len().min(HEADER_LIMIT)], file.name());
        let mut inspection = Inspection::new(format, String::new());
        if large {
            structure.diagnostic("root", "Binary structure", intelligence::Status::Limit,
                "The in-memory binary parser is limited to 128 MiB. Stream and container tags are read separately.");
            if bytes.starts_with(b"8BPS") {
                structure.coverage(
                    "root",
                    "Photoshop resource inventory",
                    intelligence::Status::Limit,
                );
            }
            if intelligence::heif::recognized(&bytes) {
                structure.coverage("root", "HEIF item inventory", intelligence::Status::Limit);
            }
            if bytes.starts_with(intelligence::exr::SIGNATURE) {
                use intelligence::exr::{CHUNKS, HEADERS, PREVIEWS, RESOURCES};
                for analyzer in [HEADERS, CHUNKS, PREVIEWS, RESOURCES] {
                    structure.coverage("root", analyzer, intelligence::Status::Limit);
                }
            }
            if intelligence::webp::recognized(&bytes) {
                use intelligence::webp::{CHUNKS, PAYLOADS, PICTURES};
                for analyzer in [CHUNKS, PICTURES, PAYLOADS] {
                    structure.coverage("root", analyzer, intelligence::Status::Limit);
                }
            }
        } else {
            details::builtin(&mut inspection, &bytes, true);
            let source = format!("{version}:{sha256}");
            intelligence::analyze(file.name(), &bytes, &tools, &source, &mut structure)?;
            structure.metric(
                "root",
                "Integrity",
                "SHA-512",
                serde_json::json!(format!("{:x}", Sha512::digest(&bytes))),
            );
        }
        structure.standard_fields(&saved);
        let mut extractors = vec![
            exif_mode(&tools, &scratch, &inspection, !large)?,
            probe(&tools, &scratch, format.media)?,
        ];
        for extractor in &extractors {
            let status = match extractor.status {
                Status::Complete => intelligence::Status::Complete,
                Status::NotApplicable => continue,
                Status::Unavailable => intelligence::Status::Unavailable,
                Status::InputLimit | Status::OutputLimit | Status::TimedOut => {
                    intelligence::Status::Limit
                }
                Status::Error => intelligence::Status::Partial,
            };
            structure.coverage_with_reason("root", &extractor.tool, status, extractor.reason);
            if let Some(tags) = &extractor.tags {
                structure.raw_tags(&extractor.tool, tags);
            }
        }
        let has_video = extractors
            .get(1)
            .and_then(|entry| entry.tags.as_ref())
            .and_then(|tags| tags.get("streams"))
            .and_then(Value::as_array)
            .is_some_and(|streams| {
                streams.iter().any(|stream| {
                    stream.get("codec_type").and_then(Value::as_str) == Some("video")
                        && stream
                            .pointer("/disposition/attached_pic")
                            .and_then(Value::as_u64)
                            != Some(1)
                })
            });
        if has_video {
            let sample = probe_frames(&tools, &scratch)?;
            if let Some(frames) = sample
                .tags
                .as_ref()
                .and_then(|tags| tags.get("frames"))
                .and_then(Value::as_array)
            {
                structure.frame_metrics(frames);
            }
            extractors.push(sample);
        }
        structure.protect_paths();
        for extractor in &mut extractors {
            extractor.protect_paths();
        }
        let mut report = DeepReport {
            algorithm: ALGORITHM.into(),
            result_id: result,
            source_version_id: version,
            file_sha256: Some(sha256),
            extractors,
            structure,
        };
        let payload = encode(&report)?;
        if payload.len() <= MAX_CACHED_BYTES
            && !report
                .extractors
                .iter()
                .any(|entry| matches!(entry.status, Status::TimedOut | Status::Error))
        {
            let tx = self.connection.unchecked_transaction()?;
            tx.execute(
                "INSERT OR IGNORE INTO metadata_deep_cache(cache_key, result) VALUES(?1, ?2)",
                params![key, payload],
            )?;
            tx.execute(
                "DELETE FROM metadata_deep_cache WHERE sequence IN
                 (SELECT sequence FROM metadata_deep_cache ORDER BY sequence DESC LIMIT -1 OFFSET 32)",
                [],
            )?;
            tx.commit()?;
        }
        filesystem(self, &file, &mut report.structure);
        Ok(report)
    }

    pub fn metadata_export_artifact(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        artifact: &str,
        destination: &std::path::Path,
    ) -> Result<()> {
        let mut file = self.current_metadata_file(target, result, version)?.asset;
        let (bytes, sha256) = verified_bytes(self, &mut file)?;
        let source = format!("{version}:{sha256}");
        let data = intelligence::extract(file.name(), &bytes, &Tools::detect(), &source, artifact)?;
        crate::assets::publish_export(destination, |output| {
            use std::io::Write;
            output.write_all(&data)?;
            Ok(())
        })
    }

    pub fn metadata_protected_tag(
        &self,
        target: Uuid,
        result: Uuid,
        version: Uuid,
        expected_hash: &str,
        reader: &str,
        key: &str,
    ) -> Result<Option<Value>> {
        if key.is_empty()
            || key.len() > MAX_TAG_KEY
            || protected::is_path(key)
            || !matches!(reader, "ExifTool" | "FFprobe" | "FFprobe frame sample")
        {
            return Err(Error::Invalid("Choose a protected metadata tag"));
        }
        let mut file = self.current_metadata_file(target, result, version)?.asset;
        let (scratch, bytes, actual_hash) = prepare(self, &mut file)?;
        if actual_hash != expected_hash {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "The protected metadata belongs to a different file version",
            ));
        }
        let tools = Tools::detect();
        let format = details::detect(&bytes[..bytes.len().min(HEADER_LIMIT)], file.name());
        let extraction = match reader {
            "ExifTool" => exif_mode(
                &tools,
                &scratch,
                &Inspection::new(format, String::new()),
                file.bytes() <= MAX_FILE_BYTES,
            )?,
            "FFprobe frame sample" if format.media => probe_frames(&tools, &scratch)?,
            _ => probe(&tools, &scratch, format.media)?,
        };
        Ok(extraction
            .tags
            .and_then(|mut tags| tags.as_object_mut()?.remove(key))
            .filter(protected::contains_path))
    }
}

pub(super) fn exif(
    tools: &Tools,
    scratch: &Scratch,
    inspection: &Inspection,
) -> Result<Extraction> {
    exif_mode(tools, scratch, inspection, true)
}

fn exif_mode(
    tools: &Tools,
    scratch: &Scratch,
    inspection: &Inspection,
    embedded: bool,
) -> Result<Extraction> {
    let tool = "ExifTool";
    if !tools::uses_exiftool(&inspection.mime) {
        return Ok(Extraction::new(tool, Status::NotApplicable));
    }
    let Some(program) = &tools.exiftool else {
        return Ok(Extraction::new(tool, Status::Unavailable));
    };
    let name = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .expect("generated name");
    let mut args = vec!["-config", "", "-j", "-G1:4", "-s", "-a", "-u"];
    if embedded {
        args.push("-ee3");
    }
    args.extend([
        "-struct",
        "-api",
        "RequestAll=3",
        "--System:all",
        "--",
        name,
    ]);
    let output = run_bounded(
        program,
        &scratch.directory,
        &args,
        Stdio::null(),
        (TOOL_DEADLINE, TOOL_LIMIT),
        &mut || Ok(()),
    )?;
    Ok(Extraction::output(tool, output, |data| {
        let mut fields = data.as_array()?.first()?.as_object()?.clone();
        fields.retain(|key, _| key != "SourceFile" && !key.starts_with("System:"));
        fields
            .values()
            .any(|tag| !tag.is_null())
            .then_some(Value::Object(fields))
    }))
}

fn probe(tools: &Tools, scratch: &Scratch, media: bool) -> Result<Extraction> {
    let tool = "FFprobe";
    if !media {
        return Ok(Extraction::new(tool, Status::NotApplicable));
    }
    let Some(program) = &tools.ffprobe else {
        return Ok(Extraction::new(tool, Status::Unavailable));
    };
    let args = [
        "-v",
        "error",
        "-protocol_whitelist",
        "fd",
        "-format_whitelist",
        tools::MEDIA_DEMUXERS,
        "-probesize",
        "8000000",
        "-analyzeduration",
        "5000000",
        "-of",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
        "-show_programs",
        "-show_program_version",
        "-i",
        "fd:",
    ];
    let output = run_bounded(
        program,
        &scratch.directory,
        &args,
        File::open(&scratch.file)?.into(),
        (TOOL_DEADLINE, TOOL_LIMIT),
        &mut || Ok(()),
    )?;
    Ok(Extraction::output(tool, output, |mut data| {
        let fields = data.as_object_mut()?;
        if let Some(format) = fields.get_mut("format").and_then(Value::as_object_mut) {
            format.remove("filename");
        }
        Some(data)
    }))
}

fn probe_frames(tools: &Tools, scratch: &Scratch) -> Result<Extraction> {
    let tool = "FFprobe frame sample";
    let Some(program) = &tools.ffprobe else {
        return Ok(Extraction::new(tool, Status::Unavailable));
    };
    let args = [
        "-v",
        "error",
        "-protocol_whitelist",
        "fd",
        "-format_whitelist",
        tools::MEDIA_DEMUXERS,
        "-select_streams",
        "V:0",
        "-read_intervals",
        "%+#48",
        "-of",
        "json",
        "-show_frames",
        "-show_entries",
        "frame=key_frame,best_effort_timestamp_time,duration_time,pict_type",
        "-i",
        "fd:",
    ];
    let output = run_bounded(
        program,
        &scratch.directory,
        &args,
        File::open(&scratch.file)?.into(),
        (Duration::from_secs(6), 256 * 1024),
        &mut || Ok(()),
    )?;
    Ok(Extraction::output(tool, output, Some))
}

fn remove_location(value: &mut Value) {
    match value {
        Value::Object(fields) => fields.retain(|key, value| {
            let key = key.to_ascii_lowercase();
            if ["gps", "location", "latitude", "longitude", "iso6709"]
                .iter()
                .any(|part| key.contains(part))
            {
                return false;
            }
            remove_location(value);
            true
        }),
        Value::Array(items) => items.iter_mut().for_each(remove_location),
        _ => {}
    }
}
