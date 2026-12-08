mod matroska;
mod wave;

use std::{io, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::super::{digest, metadata_cleaner::media};
use crate::{
    AssetFormat, Error, Result,
    local_tool::{Scratch, executable},
};

pub(in crate::project) const MAX_BYTES: u64 = 128 * 1024 * 1024;
pub(in crate::project) const MAX_PLAN: u64 = 8192;
pub(in crate::project) const WAVE_PROFILE: &str = "forge.privacy.pcm-wave.v1";
pub(in crate::project) const VIDEO_PROFILE: &str = "forge.privacy.sdr-ffv1-matroska.v1";
const IN_FORMATS: &str = "mov,matroska,mp3,aac,flac";
const MAX_FRAME_LOG: u64 = 24 * 1024 * 1024;
const MAX_DURATION_MS: u64 = 30 * 60 * 1000;

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_AV_UNSUPPORTED",
        "The audio or video is outside the verified playback profile",
    )
}

fn describe_profile(error: Error, detail: &'static str) -> Error {
    if matches!(error, Error::Link("CLEAN_AV_UNSUPPORTED", _)) {
        Error::Link("CLEAN_AV_UNSUPPORTED", detail)
    } else {
        error
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Pcm {
    rate: u32,
    channels: u16,
    bits: u16,
}

impl Pcm {
    fn alignment(&self) -> Result<usize> {
        if !(8_000..=192_000).contains(&self.rate)
            || !(1..=2).contains(&self.channels)
            || !matches!(self.bits, 8 | 16 | 24 | 32)
        {
            return Err(unsupported());
        }
        Ok(usize::from(self.channels * self.bits / 8))
    }

    fn from_stream(stream: &Value) -> Result<Self> {
        let rate = stream
            .get("sample_rate")
            .and_then(Value::as_str)
            .and_then(|rate| rate.parse().ok())
            .ok_or_else(unsupported)?;
        let channels = integer(stream, "channels")?;
        let pcm = Self {
            rate,
            channels,
            bits: 32,
        };
        pcm.alignment()?;
        if stream
            .get("channel_layout")
            .and_then(Value::as_str)
            .is_some_and(|layout| !matches!((pcm.channels, layout), (1, "mono") | (2, "stereo")))
        {
            return Err(unsupported());
        }
        Ok(pcm)
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Timeline {
    count: u64,
    start_ms: u64,
    end_ms: u64,
    sha256: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Visual {
    width: u32,
    height: u32,
    // Matroska Colour element values. An unspecified field is absent.
    matrix: Option<u8>,
    range: Option<u8>,
    transfer: Option<u8>,
    primaries: Option<u8>,
    chroma_horizontal: Option<u8>,
    chroma_vertical: Option<u8>,
}

impl Visual {
    fn from_observation(stream: &Value, frame: bool) -> Result<Self> {
        if stream.get("pix_fmt").and_then(Value::as_str) != Some("yuv420p")
            || stream
                .get("sample_aspect_ratio")
                .and_then(Value::as_str)
                .is_some_and(|s| !matches!(s, "1:1" | "0:1" | "N/A"))
            || stream
                .get("field_order")
                .and_then(Value::as_str)
                .is_some_and(|s| !matches!(s, "progressive" | "unknown"))
            || stream
                .get("interlaced_frame")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                != 0
            || stream.get("side_data_list").is_some_and(|list| {
                list.as_array().is_none_or(|items| {
                    items.iter().any(|item| {
                        !frame
                            || !matches!(
                                item.get("side_data_type").and_then(Value::as_str),
                                Some(
                                    "H.264 User Data Unregistered SEI message"
                                        | "H.265 User Data Unregistered SEI message"
                                        | "H.26[45] User Data Unregistered SEI message"
                                )
                            )
                    })
                })
            })
        {
            return Err(unsupported());
        }
        let values = |key: &str, options: &[(&str, u8)]| {
            let val = stream.get(key).and_then(Value::as_str);
            match val {
                None | Some("unknown" | "unspecified") => Ok(None),
                Some(val) => options
                    .iter()
                    .find(|(name, _)| *name == val)
                    .map(|(_, code)| Some(*code))
                    .ok_or_else(unsupported),
            }
        };
        let location = values(
            "chroma_location",
            &[("left", 1), ("center", 2), ("topleft", 3)],
        )?;
        let visual = Self {
            width: integer(stream, "width")?,
            height: integer(stream, "height")?,
            matrix: values(
                "color_space",
                &[
                    ("bt709", 1),
                    ("fcc", 4),
                    ("bt470bg", 5),
                    ("smpte170m", 6),
                    ("smpte240m", 7),
                ],
            )?,
            range: values("color_range", &[("tv", 1), ("pc", 2)])?.or(Some(1)),
            transfer: values(
                "color_transfer",
                &[
                    ("bt709", 1),
                    ("gamma22", 4),
                    ("gamma28", 5),
                    ("smpte170m", 6),
                    ("smpte240m", 7),
                    ("iec61966-2-1", 13),
                ],
            )?,
            primaries: values(
                "color_primaries",
                &[
                    ("bt709", 1),
                    ("bt470m", 4),
                    ("bt470bg", 5),
                    ("smpte170m", 6),
                    ("smpte240m", 7),
                ],
            )?,
            chroma_horizontal: location.map(|n| if n == 2 { 2 } else { 1 }),
            chroma_vertical: location.map(|n| if n == 3 { 1 } else { 2 }),
        };
        visual.frame_bytes()?;
        Ok(visual)
    }

    fn frame_bytes(&self) -> Result<usize> {
        if !(2..=3840).contains(&self.width)
            || !(2..=2160).contains(&self.height)
            || !self.width.is_multiple_of(2)
            || !self.height.is_multiple_of(2)
        {
            return Err(unsupported());
        }
        Ok(self.width as usize * self.height as usize * 3 / 2)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "format", rename_all = "camelCase", deny_unknown_fields)]
enum Plan {
    Wave {
        pcm: Pcm,
        sample_sha256: String,
    },
    Video {
        visual: Visual,
        picture: Timeline,
        audio: Option<(Pcm, Timeline)>,
        track_sha256: String,
        artifact_sha256: String,
    },
}

fn integer<T: TryFrom<u64>>(data: &Value, key: &str) -> Result<T> {
    data.get(key)
        .and_then(Value::as_u64)
        .and_then(|value| value.try_into().ok())
        .ok_or_else(unsupported)
}

struct Tools {
    ffmpeg: std::path::PathBuf,
    ffprobe: Option<std::path::PathBuf>,
}

impl Tools {
    fn new() -> Result<Self> {
        let unavailable = || {
            Error::Link(
                "CLEAN_AV_RUNTIME_MISSING",
                "The supported FFmpeg runtime is required to fully decode this input",
            )
        };
        Ok(Self {
            ffmpeg: executable("FORGE_MEDIA_FFMPEG", "ffmpeg").ok_or_else(unavailable)?,
            ffprobe: executable("FORGE_METADATA_FFPROBE", "ffprobe"),
        })
    }

    fn inspect(
        &self,
        scratch: &Scratch,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Value> {
        let ffprobe = self.ffprobe.as_deref().ok_or(Error::Link(
            "CLEAN_AV_RUNTIME_MISSING",
            "FFprobe is required to enumerate the input tracks",
        ))?;
        let output = media::tool(
            ffprobe,
            scratch,
            &scratch.file,
            &[
                "-v",
                "error",
                "-protocol_whitelist",
                "fd",
                "-format_whitelist",
                IN_FORMATS,
                "-show_format",
                "-show_streams",
                "-of",
                "json",
                "fd:",
            ],
            20,
            1024 * 1024,
            checkpoint,
        )?;
        serde_json::from_slice(&output).map_err(|_| unsupported())
    }

    fn check_appearance(
        &self,
        scratch: &Scratch,
        index: &str,
        visual: &Visual,
        frame_count: u64,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<()> {
        let ffprobe = self.ffprobe.as_deref().ok_or_else(unsupported)?;
        let fields = "frame=width,height,pix_fmt,sample_aspect_ratio,interlaced_frame,color_range,color_space,color_primaries,color_transfer,chroma_location:frame_side_data=side_data_type";
        let output = media::tool(
            ffprobe,
            scratch,
            &scratch.file,
            &[
                "-v",
                "error",
                "-threads",
                "2",
                "-protocol_whitelist",
                "fd",
                "-format_whitelist",
                IN_FORMATS,
                "-select_streams",
                index,
                "-show_frames",
                "-show_entries",
                fields,
                "-of",
                "json",
                "fd:",
            ],
            120,
            MAX_FRAME_LOG,
            checkpoint,
        )?;
        let parsed: Value = serde_json::from_slice(&output).map_err(|_| unsupported())?;
        let frames = parsed
            .get("frames")
            .and_then(Value::as_array)
            .ok_or_else(unsupported)?;
        if frames.len() as u64 != frame_count
            || frames
                .iter()
                .any(|frame| Visual::from_observation(frame, true).as_ref().ok() != Some(visual))
        {
            return Err(Error::Link(
                "CLEAN_AV_DISPLAY_PROFILE",
                "The complete video does not have one supported SDR presentation",
            ));
        }
        Ok(())
    }

    fn convert(
        &self,
        scratch: &Scratch,
        formats: &str,
        args: &[&str],
        max: u64,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Vec<u8>> {
        let mut command = vec![
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-xerror",
            "-err_detect",
            "explode",
            "-threads",
            "2",
            "-filter_threads",
            "2",
            "-protocol_whitelist",
            "fd,pipe",
            "-format_whitelist",
            formats,
            "-noautorotate",
            "-i",
            "fd:",
        ];
        command.extend_from_slice(args);
        command.push("pipe:1");
        media::tool(
            &self.ffmpeg,
            scratch,
            &scratch.file,
            &command,
            120,
            max,
            checkpoint,
        )
    }

    fn video_timeline(
        &self,
        scratch: &Scratch,
        formats: &str,
        index: &str,
        visual: &Visual,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Timeline> {
        let data = self.convert(
            scratch,
            formats,
            &[
                "-map",
                index,
                "-an",
                "-c:v",
                "rawvideo",
                "-threads",
                "2",
                "-pix_fmt",
                "yuv420p",
                "-fps_mode",
                "passthrough",
                "-enc_time_base:v",
                "1/1000",
                "-f",
                "framehash",
                "-hash",
                "sha256",
            ],
            MAX_FRAME_LOG,
            checkpoint,
        )?;
        frame_timeline(&data, visual.frame_bytes()?, None)
    }

    fn audio_timeline(
        &self,
        scratch: &Scratch,
        formats: &str,
        index: &str,
        pcm: &Pcm,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Timeline> {
        let data = self.convert(
            scratch,
            formats,
            &[
                "-map",
                index,
                "-vn",
                "-af",
                "asetnsamples=n=1024:p=0",
                "-c:a",
                "pcm_s32le",
                "-enc_time_base:a",
                "1/1000",
                "-f",
                "framehash",
                "-hash",
                "sha256",
            ],
            MAX_FRAME_LOG,
            checkpoint,
        )?;
        frame_timeline(&data, pcm.alignment()?, Some(pcm.rate))
    }
}

fn frame_timeline(data: &[u8], unit_bytes: usize, rate: Option<u32>) -> Result<Timeline> {
    let log = std::str::from_utf8(data).map_err(|_| unsupported())?;
    if !log.lines().any(|line| line == "#tb 0: 1/1000") {
        return Err(unsupported());
    }
    let mut count = 0u64;
    let mut first = None;
    let mut end = 0u64;
    let mut previous = None;
    let mut hash = Sha256::new();
    for record in log.lines().filter(|line| !line.starts_with('#')) {
        let mut fields = record.split(',').map(str::trim);
        let [
            Some("0"),
            Some(dts),
            Some(pts),
            Some(duration),
            Some(size),
            Some(sha),
            None,
        ] = std::array::from_fn(|_| fields.next())
        else {
            return Err(unsupported());
        };
        let number = |text: &str| text.parse::<u64>().map_err(|_| unsupported());
        let pts = number(pts)?;
        let duration = number(duration)?;
        let size = number(size)? as usize;
        if pts != number(dts)?
            || pts > MAX_DURATION_MS
            || previous.is_some_and(|last| last >= pts)
            || !valid_digest(sha)
        {
            return Err(unsupported());
        }
        let start = *first.get_or_insert(pts);
        if let Some(rate) = rate {
            if !size.is_multiple_of(unit_bytes) || size == 0 || size / unit_bytes > 1024 {
                return Err(unsupported());
            }
            let wanted = start + count * 1000 / u64::from(rate);
            if pts.abs_diff(wanted) > 2 {
                return Err(Error::Link(
                    "CLEAN_AV_TIMELINE",
                    "The audio has discontinuous or ambiguous sample timestamps",
                ));
            }
            count += (size / unit_bytes) as u64;
            end = start + (count * 1000).div_ceil(u64::from(rate));
        } else {
            if size != unit_bytes || !(1..=1000).contains(&duration) {
                return Err(unsupported());
            }
            hash.update(pts.to_le_bytes());
            hash.update(duration.to_le_bytes());
            count += 1;
            end = pts + duration;
        }
        record_content_digest(&mut hash, size, sha);
        previous = Some(pts);
    }
    let start_ms = first.ok_or_else(unsupported)?;
    if end > MAX_DURATION_MS
        || (rate.is_none() && count.saturating_mul(unit_bytes as u64) > 256 * 1024 * 1024 * 1024)
    {
        return Err(Error::Limit);
    }
    Ok(Timeline {
        count,
        start_ms,
        end_ms: end,
        sha256: format!("{:x}", hash.finalize()),
    })
}

fn valid_digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn record_content_digest(hash: &mut Sha256, bytes: usize, digest: &str) {
    hash.update((bytes as u64).to_le_bytes());
    hash.update(digest.as_bytes());
}

fn classify_tracks(
    report: &Value,
    video_input: bool,
    full: bool,
) -> Result<(Option<&Value>, Option<&Value>)> {
    let tracks = report
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(unsupported)?;
    if !(1..=32).contains(&tracks.len()) {
        return Err(unsupported());
    }
    let mut video = None;
    let mut audio = None;
    for track in tracks {
        let kind = track.get("codec_type").and_then(Value::as_str);
        if kind == Some("video")
            && track
                .pointer("/disposition/attached_pic")
                .and_then(Value::as_u64)
                == Some(1)
        {
            continue;
        }
        match kind {
            Some("video") if video_input && video.is_none() => video = Some(track),
            Some("audio") if audio.is_none() => audio = Some(track),
            Some("data")
                if video_input
                    && full
                    && track.get("codec_tag_string").and_then(Value::as_str) == Some("tmcd") => {}
            _ => {
                return Err(Error::Link(
                    "CLEAN_AV_TRACK_POLICY",
                    "An extra playable or auxiliary track has no approved preservation rule",
                ));
            }
        }
    }
    if video_input && video.is_none() || !video_input && audio.is_none() {
        return Err(unsupported());
    }
    Ok((video, audio))
}

fn stream_index(track: &Value) -> Result<String> {
    let index: u32 = integer(track, "index")?;
    Ok(format!("0:{index}"))
}

pub(in crate::project) fn rebuild(
    format: AssetFormat,
    source: &[u8],
    full: bool,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(AssetFormat, Vec<u8>, Vec<u8>)> {
    if format == AssetFormat::Wav {
        let (pcm, data) = wave::source(source)?;
        let bytes = wave::encode(&pcm, data)?;
        return Ok((
            AssetFormat::Wav,
            bytes,
            serde_json::to_vec(&Plan::Wave {
                pcm,
                sample_sha256: digest(data),
            })?,
        ));
    }
    let video_input = matches!(
        format,
        AssetFormat::Mp4 | AssetFormat::Mov | AssetFormat::Mkv | AssetFormat::Webm
    );
    let probe_kind = match format {
        AssetFormat::Mp3 => "mp3",
        AssetFormat::Flac => "flac",
        AssetFormat::Aac => "aac",
        AssetFormat::Mp4 | AssetFormat::Mov | AssetFormat::M4a => "mov",
        AssetFormat::Mkv | AssetFormat::Webm => "matroska",
        _ => return Err(unsupported()),
    };
    let scratch = Scratch::new("media.bin", source)?;
    let tools = Tools::new()?;
    let report = tools.inspect(&scratch, checkpoint)?;
    if !report
        .pointer("/format/format_name")
        .and_then(Value::as_str)
        .is_some_and(|names| names.split(',').any(|name| name == probe_kind))
    {
        return Err(unsupported());
    }
    let (video, audio) = classify_tracks(&report, video_input, full)?;
    let audio = audio
        .map(|track| Ok::<_, Error>((Pcm::from_stream(track)?, stream_index(track)?)))
        .transpose()?;
    let (output, bytes, plan) = if let Some(video) = video {
        let visual = Visual::from_observation(video, false).map_err(|error| {
            describe_profile(error, "The video track uses unsupported display properties")
        })?;
        let index = stream_index(video)?;
        let picture = tools
            .video_timeline(&scratch, IN_FORMATS, &index, &visual, checkpoint)
            .map_err(|error| {
                describe_profile(error, "The decoded video has an unsupported frame timeline")
            })?;
        tools.check_appearance(
            &scratch,
            index.trim_start_matches("0:"),
            &visual,
            picture.count,
            checkpoint,
        )?;
        let mut args = vec![
            "-map",
            &index,
            "-map_metadata",
            "-1",
            "-map_metadata:s",
            "-1",
            "-map_chapters",
            "-1",
            "-c:v",
            "ffv1",
            "-level",
            "3",
            "-slicecrc",
            "1",
            "-g",
            "1",
            "-threads",
            "2",
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "passthrough",
            "-disposition:v",
            "default",
            "-flags:v",
            "+bitexact",
        ];
        let audio = if let Some((pcm, ref index)) = audio {
            args.extend([
                "-map",
                index,
                "-c:a",
                "pcm_s32le",
                "-disposition:a",
                "default",
            ]);
            let timeline = tools
                .audio_timeline(&scratch, IN_FORMATS, index, &pcm, checkpoint)
                .map_err(|error| {
                    describe_profile(
                        error,
                        "The decoded audio has an unsupported sample timeline",
                    )
                })?;
            Some((pcm, timeline))
        } else {
            None
        };
        args.extend([
            "-fflags",
            "+bitexact",
            "-strict",
            "experimental",
            "-live",
            "1",
            "-write_crc32",
            "0",
            "-f",
            "matroska",
        ]);
        let muxed = tools.convert(&scratch, IN_FORMATS, &args, MAX_BYTES, checkpoint)?;
        let (bytes, track_sha256) = matroska::rebuild(&muxed, &visual, &picture, audio.as_ref())
            .map_err(|error| {
                describe_profile(
                    error,
                    "The generated Matroska track layout is outside the verified profile",
                )
            })?;
        let artifact_sha256 = digest(&bytes);
        (
            AssetFormat::Mkv,
            bytes,
            Plan::Video {
                visual,
                picture,
                audio,
                track_sha256,
                artifact_sha256,
            },
        )
    } else {
        let (pcm, index) = audio.ok_or_else(unsupported)?;
        let timeline = tools.audio_timeline(&scratch, IN_FORMATS, &index, &pcm, checkpoint)?;
        let data = tools.convert(
            &scratch,
            IN_FORMATS,
            &["-map", &index, "-vn", "-c:a", "pcm_s32le", "-f", "s32le"],
            MAX_BYTES - 44,
            checkpoint,
        )?;
        let align = pcm.alignment()?;
        let mut expected_samples = Sha256::new();
        for block in data.chunks(1024 * align) {
            record_content_digest(&mut expected_samples, block.len(), &digest(block));
        }
        if timeline.start_ms != 0
            || data.len() as u64 != timeline.count * align as u64
            || format!("{:x}", expected_samples.finalize()) != timeline.sha256
        {
            return Err(Error::Link(
                "CLEAN_AV_TIMELINE",
                "The complete audio timeline cannot be preserved as a continuous WAVE stream",
            ));
        }
        let bytes = wave::encode(&pcm, &data)?;
        (
            AssetFormat::Wav,
            bytes,
            Plan::Wave {
                pcm,
                sample_sha256: digest(&data),
            },
        )
    };
    Ok((output, bytes, serde_json::to_vec(&plan)?))
}

fn verify_plan(bytes: &[u8], plan: Plan, ffmpeg: Option<&Path>) -> Result<&'static str> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(Error::Limit);
    }
    match plan {
        Plan::Wave { pcm, sample_sha256 } => {
            wave::verify(bytes, &pcm, &sample_sha256)?;
            Ok(WAVE_PROFILE)
        }
        Plan::Video {
            visual,
            picture,
            audio,
            track_sha256,
            artifact_sha256,
        } => {
            if digest(bytes) != artifact_sha256 {
                return Err(unsupported());
            }
            matroska::verify(bytes, &visual, &picture, audio.as_ref(), &track_sha256)?;
            let scratch = Scratch::new("approved.mkv", bytes)?;
            let ffmpeg = ffmpeg
                .filter(|path| path.is_absolute() && path.is_file())
                .ok_or_else(unsupported)?;
            let tools = Tools {
                ffmpeg: ffmpeg.to_owned(),
                ffprobe: None,
            };
            if tools.video_timeline(&scratch, "matroska", "0:0", &visual, &mut || Ok(()))?
                != picture
            {
                return Err(unsupported());
            }
            if let Some((pcm, timeline)) = audio
                && tools.audio_timeline(&scratch, "matroska", "0:1", &pcm, &mut || Ok(()))?
                    != timeline
            {
                return Err(unsupported());
            }
            Ok(VIDEO_PROFILE)
        }
    }
}

#[doc(hidden)]
pub fn verify(bytes: &[u8], expected: &[u8], ffmpeg: Option<&Path>) -> io::Result<Value> {
    let invalid = |_| io::Error::new(io::ErrorKind::InvalidData, "INVALID_VERIFIED_AV");
    let plan = serde_json::from_slice(expected).map_err(invalid)?;
    let profile = verify_plan(bytes, plan, ffmpeg)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "INVALID_VERIFIED_AV"))?;
    Ok(
        serde_json::json!({ "profile": profile, "sha256": digest(bytes), "bytes": bytes.len(), "approvedDigest": digest(expected) }),
    )
}
