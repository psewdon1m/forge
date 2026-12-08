use std::collections::BTreeMap;

use super::{MAX_BYTES, Pcm, Timeline, Visual, digest, unsupported};
use crate::{Error, Result};

const HEADER: u32 = 0x1a45dfa3;
const SEGMENT: u32 = 0x18538067;
const INFO: u32 = 0x1549a966;
const TRACKS: u32 = 0x1654ae6b;
const CLUSTER: u32 = 0x1f43b675;
const HEADER_DATA: &[u8] = b"\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04\x42\xf3\x81\x08\x42\x82\x88matroska\x42\x87\x81\x04\x42\x85\x81\x02";

struct Element<'a> {
    id: u32,
    body: &'a [u8],
    encoded: &'a [u8],
}

fn read<'a>(bytes: &mut &'a [u8], live_segment: bool) -> Result<Element<'a>> {
    let id_size = bytes.first().ok_or_else(unsupported)?.leading_zeros() as usize + 1;
    if id_size > 4 {
        return Err(unsupported());
    }
    let (id, rest) = bytes.split_at_checked(id_size).ok_or_else(unsupported)?;
    let id = id.iter().fold(0u32, |num, &b| num << 8 | u32::from(b));
    let size_width = rest.first().ok_or_else(unsupported)?.leading_zeros() as usize + 1;
    if size_width > 8 {
        return Err(unsupported());
    }
    let (size, rest) = rest.split_at_checked(size_width).ok_or_else(unsupported)?;
    let marker = 1 << (8 - size_width);
    let size = size[1..]
        .iter()
        .fold(u64::from(size[0] ^ marker), |num, &b| {
            num << 8 | u64::from(b)
        });
    let size = if size == (1 << (7 * size_width)) - 1 {
        if id != SEGMENT || !live_segment {
            return Err(unsupported());
        }
        rest.len()
    } else {
        usize::try_from(size).map_err(|_| unsupported())?
    };
    let (body, remaining) = rest.split_at_checked(size).ok_or_else(unsupported)?;
    let encoded = &bytes[..id_size + size_width + size];
    *bytes = remaining;
    Ok(Element { id, body, encoded })
}

fn put(output: &mut Vec<u8>, id: u32, body: &[u8]) {
    let id_width = (32 - id.leading_zeros()).div_ceil(8) as usize;
    output.extend_from_slice(&id.to_be_bytes()[4 - id_width..]);
    let size = body.len() as u64;
    let size_width = (1..=8).find(|width| size < (1 << (width * 7)) - 1).unwrap();
    output.extend_from_slice(&(size | 1 << (size_width * 7)).to_be_bytes()[8 - size_width..]);
    output.extend_from_slice(body);
}

fn segment(mut bytes: &[u8], live: bool) -> Result<&[u8]> {
    let header = read(&mut bytes, false)?;
    if header.id != HEADER || header.body != HEADER_DATA {
        return Err(unsupported());
    }
    let segment = read(&mut bytes, live)?;
    if segment.id != SEGMENT || !bytes.is_empty() {
        return Err(unsupported());
    }
    Ok(segment.body)
}

fn info(picture: &Timeline, audio: Option<&(Pcm, Timeline)>) -> Vec<u8> {
    let end = audio.map_or(picture.end_ms, |(_, proof)| {
        picture.end_ms.max(proof.end_ms)
    });
    let mut body = Vec::new();
    put(&mut body, 0x2ad7b1, &[0x0f, 0x42, 0x40]);
    put(&mut body, 0x4d80, b"");
    put(&mut body, 0x5741, b"");
    put(&mut body, 0x4489, &(end as f64).to_be_bytes());
    body
}

fn fields<'a>(mut data: &'a [u8], allow: &[u32]) -> Result<Fields<'a>> {
    let mut values = BTreeMap::new();
    while !data.is_empty() {
        let entry = read(&mut data, false)?;
        if !allow.contains(&entry.id) || values.insert(entry.id, entry.body).is_some() {
            return Err(unsupported());
        }
    }
    Ok(values)
}

fn unsigned(bytes: &[u8]) -> Result<u64> {
    if !(1..=8).contains(&bytes.len()) {
        return Err(unsupported());
    }
    Ok(bytes.iter().fold(0u64, |num, &b| num << 8 | u64::from(b)))
}

type Fields<'a> = BTreeMap<u32, &'a [u8]>;

fn get<'a>(data: &Fields<'a>, key: u32) -> Result<&'a [u8]> {
    data.get(&key).copied().ok_or_else(unsupported)
}

fn integer(data: &Fields<'_>, key: u32) -> Result<u64> {
    unsigned(get(data, key)?)
}

fn optional_integer(data: &Fields<'_>, key: u32) -> Result<Option<u64>> {
    data.get(&key).map(|value| unsigned(value)).transpose()
}

fn track(data: &[u8], number: u64) -> Result<Fields<'_>> {
    let values = fields(
        data,
        &[
            0xd7, 0x73c5, 0x9c, 0x22b59c, 0x86, 0x83, 0x23e383, 0xe0, 0xe1, 0x63a2, 0x88,
        ],
    )?;
    if integer(&values, 0xd7)? != number
        || integer(&values, 0x73c5)? != number
        || integer(&values, 0x9c)? != 0
        || get(&values, 0x22b59c)? != b"und"
        || optional_integer(&values, 0x88)?.unwrap_or(1) != 1
    {
        return Err(unsupported());
    }
    Ok(values)
}

fn video_track(data: &[u8], visual: &Visual) -> Result<()> {
    let values = track(data, 1)?;
    if integer(&values, 0x83)? != 1
        || values.contains_key(&0xe1)
        || get(&values, 0x86)? != b"V_FFV1"
        || !(4..=512).contains(&get(&values, 0x63a2)?.len())
        || optional_integer(&values, 0x23e383)?
            .is_some_and(|n| !(8_000_000..=1_000_000_000).contains(&n))
    {
        return Err(unsupported());
    }
    let displayed = fields(
        get(&values, 0xe0)?,
        &[0xb0, 0xba, 0x9a, 0x55b0, 0x54b0, 0x54ba, 0x54b2],
    )?;
    if integer(&displayed, 0xb0)? != u64::from(visual.width)
        || integer(&displayed, 0xba)? != u64::from(visual.height)
        || !matches!(optional_integer(&displayed, 0x9a)?, None | Some(0 | 2))
        || optional_integer(&displayed, 0x54b0)?.is_some_and(|n| n != u64::from(visual.width))
        || optional_integer(&displayed, 0x54ba)?.is_some_and(|n| n != u64::from(visual.height))
        || optional_integer(&displayed, 0x54b2)?.unwrap_or(0) != 0
    {
        return Err(unsupported());
    }
    let allowed = [
        (0x55b1, visual.matrix),
        (0x55b9, visual.range),
        (0x55ba, visual.transfer),
        (0x55bb, visual.primaries),
        (0x55b7, visual.chroma_horizontal),
        (0x55b8, visual.chroma_vertical),
    ];
    let colours = fields(
        displayed.get(&0x55b0).copied().unwrap_or_default(),
        &allowed.map(|(id, _)| id),
    )?;
    for (key, value) in allowed {
        if optional_integer(&colours, key)? != value.map(u64::from) {
            return Err(unsupported());
        }
    }
    Ok(())
}

fn audio_track(data: &[u8], pcm: &Pcm) -> Result<()> {
    let values = track(data, 2)?;
    if integer(&values, 0x83)? != 2
        || get(&values, 0x86)? != b"A_PCM/INT/LIT"
        || [0xe0, 0x63a2, 0x23e383]
            .iter()
            .any(|id| values.contains_key(id))
    {
        return Err(unsupported());
    }
    let audio = fields(get(&values, 0xe1)?, &[0x9f, 0xb5, 0x6264])?;
    if get(&audio, 0xb5)? != f64::from(pcm.rate).to_be_bytes()
        || integer(&audio, 0x9f)? != u64::from(pcm.channels)
        || integer(&audio, 0x6264)? != 32
        || pcm.bits != 32
    {
        return Err(unsupported());
    }
    Ok(())
}

fn tracks(mut data: &[u8], visual: &Visual, audio: Option<&(Pcm, Timeline)>) -> Result<()> {
    let video = read(&mut data, false)?;
    if video.id != 0xae {
        return Err(unsupported());
    }
    video_track(video.body, visual)?;
    if let Some((pcm, _)) = audio {
        let sound = read(&mut data, false)?;
        if sound.id != 0xae {
            return Err(unsupported());
        }
        audio_track(sound.body, pcm)?;
    }
    if !data.is_empty() {
        return Err(unsupported());
    }
    Ok(())
}

pub(super) fn rebuild(
    bytes: &[u8],
    visual: &Visual,
    picture: &Timeline,
    audio: Option<&(Pcm, Timeline)>,
) -> Result<(Vec<u8>, String)> {
    let mut source = segment(bytes, true)?;
    let mut body = Vec::with_capacity(source.len());
    put(&mut body, INFO, &info(picture, audio));
    let mut track_digest = None;
    while !source.is_empty() {
        let element = read(&mut source, false)?;
        match element.id {
            TRACKS if track_digest.is_none() => {
                tracks(element.body, visual, audio)?;
                track_digest = Some(digest(element.body));
                put(&mut body, TRACKS, element.body);
            }
            CLUSTER if track_digest.is_some() => body.extend_from_slice(element.encoded),
            0x114d9b74 | 0xec | INFO | 0x1254c367 => {}
            _ => return Err(unsupported()),
        }
    }
    let track_digest = track_digest.ok_or_else(unsupported)?;
    let mut output = Vec::with_capacity(body.len() + 64);
    put(&mut output, HEADER, HEADER_DATA);
    put(&mut output, SEGMENT, &body);
    if output.len() as u64 > MAX_BYTES {
        return Err(Error::Limit);
    }
    Ok((output, track_digest))
}

#[derive(Default)]
struct Blocks {
    last: Option<u64>,
    count: u64,
}

impl Blocks {
    fn add(&mut self, pts: u64, amount: u64, expected: &Timeline) -> Result<()> {
        if self.last.is_none() && pts != expected.start_ms
            || self.last.is_some_and(|last| last >= pts)
            || pts >= expected.end_ms
        {
            return Err(unsupported());
        }
        self.last = Some(pts);
        self.count += amount;
        Ok(())
    }
}

pub(super) fn verify(
    bytes: &[u8],
    visual: &Visual,
    picture: &Timeline,
    audio: Option<&(Pcm, Timeline)>,
    track_digest: &str,
) -> Result<()> {
    let mut source = segment(bytes, false)?;
    let metadata = read(&mut source, false)?;
    if metadata.id != INFO || metadata.body != info(picture, audio) {
        return Err(unsupported());
    }
    let track = read(&mut source, false)?;
    if track.id != TRACKS || digest(track.body) != track_digest {
        return Err(unsupported());
    }
    tracks(track.body, visual, audio)?;
    let mut frames = Blocks::default();
    let mut samples = Blocks::default();
    let mut previous_cluster = None;
    while !source.is_empty() {
        let mut cluster = read(&mut source, false)?;
        if cluster.id != CLUSTER {
            return Err(unsupported());
        }
        let timestamp = read(&mut cluster.body, false)?;
        let base = unsigned(timestamp.body)?;
        if timestamp.id != 0xe7
            || cluster.body.is_empty()
            || previous_cluster.is_some_and(|prev| prev > base)
        {
            return Err(unsupported());
        }
        previous_cluster = Some(base);
        while !cluster.body.is_empty() {
            let block = read(&mut cluster.body, false)?;
            if block.id != 0xa3 || block.body.len() < 5 || block.body[3] != 0x80 {
                return Err(unsupported());
            }
            let delta = i16::from_be_bytes(block.body[1..3].try_into().unwrap());
            let pts = base
                .checked_add_signed(i64::from(delta))
                .ok_or_else(unsupported)?;
            match block.body[0] {
                0x81 => frames.add(pts, 1, picture)?,
                0x82 => {
                    let (pcm, proof) = audio.ok_or_else(unsupported)?;
                    let align = pcm.alignment()?;
                    let bytes = block.body.len() - 4;
                    let ideal = proof.start_ms + samples.count * 1000 / u64::from(pcm.rate);
                    if !bytes.is_multiple_of(align) || pts.abs_diff(ideal) > 2 {
                        return Err(unsupported());
                    }
                    samples.add(pts, (bytes / align) as u64, proof)?;
                }
                _ => return Err(unsupported()),
            }
        }
    }
    if frames.count != picture.count || samples.count != audio.map_or(0, |(_, proof)| proof.count) {
        return Err(unsupported());
    }
    Ok(())
}
