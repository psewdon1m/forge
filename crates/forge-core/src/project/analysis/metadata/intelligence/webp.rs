use std::{ops::Range, time::Instant};

use serde_json::json;

use super::{
    Intelligence, MAX_BLOCKS, Relationship, Status, StructureResource, containers::Members,
    issues::StructureIssue as Issue, structures::le,
};

pub(in crate::project::analysis::metadata) const CHUNKS: &str = "WebP container";
pub(in crate::project::analysis::metadata) const PICTURES: &str = "WebP image and frame layout";
pub(in crate::project::analysis::metadata) const PAYLOADS: &str = "WebP embedded payloads";
const ANIMATED: u8 = 0x02;
const METADATA_FLAGS: u8 = 0x2c;

pub(in crate::project::analysis::metadata) fn recognized(bytes: &[u8]) -> bool {
    bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
}

pub(super) fn inspect<'data>(
    report: &mut Intelligence,
    file: &str,
    bytes: &'data [u8],
    deadline: Instant,
) -> Members<'data> {
    let mut scan = Inventory {
        report,
        file,
        members: Members::borrowed(PAYLOADS),
        deadline,
    };
    scan.report
        .fact(file, "RIFF", "Container type", json!("WEBP"));
    scan.report
        .coverage(file, "WebP pixel decoding", Status::Unsupported);
    let container = scan.container(bytes);
    let status = match &container {
        Ok((_, 0)) => Status::Complete,
        Ok((_, _)) => {
            scan.report
                .structure_issue(file, CHUNKS, Issue::WebpTrailingData);
            Status::Partial
        }
        Err(issue) => {
            scan.report.structure_issue(file, CHUNKS, *issue);
            issue.status()
        }
    };
    scan.report.coverage(file, CHUNKS, status);
    scan.report.coverage(file, "RIFF chunks", status);

    if let Ok((chunks, _)) = container {
        let metadata = scan.metadata(&chunks);
        let layout = scan.layout(&chunks);
        scan.report.coverage(
            file,
            PICTURES,
            layout.map_or_else(Issue::status, |()| Status::Complete),
        );
        if let Err(issue) = layout {
            scan.report.structure_issue(file, PICTURES, issue);
        }
        if let Err(issue) = metadata {
            scan.members.reasons.push(issue);
        }
        if let Err(issue) = layout {
            scan.members.status = if scan.members.entries.is_empty() {
                issue.status()
            } else {
                Status::Partial
            };
        } else if let Err(issue) = metadata {
            scan.members.status = issue.status();
        }
    } else {
        scan.report.coverage(file, PICTURES, Status::Unavailable);
        scan.members.status = Status::Unavailable;
    }
    scan.members
}

#[derive(Clone)]
struct Chunk<'a> {
    kind: &'a [u8; 4],
    payload: &'a [u8],
    range: Range<usize>,
}

impl<'a> Chunk<'a> {
    fn read(bytes: &'a [u8], offset: &mut usize, origin: usize) -> Option<Self> {
        let start = *offset;
        let kind = bytes.get(start..start + 4)?.try_into().ok()?;
        let size = u32::from_le_bytes(le(bytes, start + 4)?) as usize;
        let payload = start + 8;
        let end = payload.checked_add(size)?;
        let data = bytes.get(payload..end)?;
        if size % 2 == 1 && bytes.get(end) != Some(&0) {
            return None;
        }
        *offset = end + size % 2;
        Some(Self {
            kind,
            payload: data,
            range: origin + start..origin + end,
        })
    }

    fn body_start(&self) -> usize {
        self.range.start + 8
    }
}

struct Inventory<'a, 'data> {
    report: &'a mut Intelligence,
    file: &'a str,
    members: Members<'data>,
    deadline: Instant,
}

impl<'data> Inventory<'_, 'data> {
    fn container(&mut self, bytes: &'data [u8]) -> Result<(Vec<Chunk<'data>>, usize), Issue> {
        let declared =
            u32::from_le_bytes(le(bytes, 4).ok_or(Issue::WebpContainerInvalid)?) as usize;
        let end = declared
            .checked_add(8)
            .filter(|&end| end >= 12 && end <= bytes.len() && end % 2 == 0)
            .ok_or(Issue::WebpContainerInvalid)?;
        self.report
            .fact(self.file, CHUNKS, "Declared RIFF bytes", json!(end));
        let trailing = bytes.len() - end;
        self.report.metric(
            self.file,
            CHUNKS,
            "Bytes after RIFF container",
            json!(trailing),
        );

        let mut chunks = Vec::new();
        let mut offset = 12;
        while offset < end {
            self.check_time()?;
            let chunk =
                Chunk::read(&bytes[..end], &mut offset, 0).ok_or(Issue::WebpContainerInvalid)?;
            if !self.report.block(
                self.file,
                &String::from_utf8_lossy(chunk.kind),
                chunk.range.start,
                chunk.range.len(),
            ) {
                return Err(Issue::StructureBlockLimit);
            }
            chunks.push(chunk);
        }
        Ok((chunks, trailing))
    }

    fn metadata(&mut self, chunks: &[Chunk<'data>]) -> Result<(), Issue> {
        let mut seen = [0; 3];
        for chunk in chunks {
            let (index, label, extension) = match chunk.kind {
                b"ICCP" => (0, "ICC profile", "icc"),
                b"EXIF" => (1, "Exif", "bin"),
                b"XMP " => (2, "XMP", "xmp"),
                _ => continue,
            };
            seen[index] += 1;
            let id = self.resource(
                self.file,
                &format!("{label} {}", seen[index]),
                label,
                &chunk.range,
            )?;
            if chunk.payload.is_empty() {
                self.report
                    .structure_issue(&id, PAYLOADS, Issue::WebpMetadataInvalid);
                self.members.status = Status::Partial;
                continue;
            }
            self.payload(
                &id,
                format!("webp-metadata-{}-{}.{}", index + 1, seen[index], extension),
                chunk.payload,
            );
        }
        let flags = chunks
            .first()
            .filter(|chunk| chunk.kind == b"VP8X")
            .and_then(|chunk| chunk.payload.first())
            .copied()
            .unwrap_or(0);
        let observed = (u8::from(seen[0] != 0) * 0x20)
            | (u8::from(seen[1] != 0) * 0x08)
            | (u8::from(seen[2] != 0) * 0x04);
        if seen.iter().any(|&count| count > 1) || flags & METADATA_FLAGS != observed {
            self.report
                .structure_issue(self.file, PAYLOADS, Issue::WebpMetadataInvalid);
            self.members.status = Status::Partial;
        }
        Ok(())
    }

    fn layout(&mut self, chunks: &[Chunk<'data>]) -> Result<(), Issue> {
        let header = match chunks.first().filter(|chunk| chunk.kind == b"VP8X") {
            Some(chunk) => Some(extended(chunk.payload).ok_or(Issue::WebpImageInvalid)?),
            None => None,
        };
        if let Some(header) = &header {
            self.report.fact(
                self.file,
                PICTURES,
                "Canvas dimensions",
                json!(header.canvas),
            );
            self.report.fact(
                self.file,
                PICTURES,
                "Animation declared",
                json!(header.animated),
            );
            self.report
                .fact(self.file, PICTURES, "Alpha declared", json!(header.alpha));
        }
        let animated = header.as_ref().is_some_and(|header| header.animated);
        let feature_start = usize::from(header.is_some());
        let mut animation = false;
        let mut frames = 0;
        let mut duration = 0;
        let mut image = Image::default();
        let mut color_profile = false;
        for chunk in &chunks[feature_start..] {
            self.check_time()?;
            match chunk.kind {
                b"VP8X" => return Err(Issue::WebpImageInvalid),
                b"ICCP" => {
                    if frames != 0 || animation || image.picture.is_some() || image.alpha.is_some()
                    {
                        return Err(Issue::WebpImageInvalid);
                    }
                    color_profile = true;
                }
                b"ANIM" if animated && !animation && chunk.payload.len() == 6 => {
                    animation = true;
                    let [blue, green, red, alpha] = le(chunk.payload, 0).expect("background color");
                    let loops = u16::from_le_bytes(le(chunk.payload, 4).expect("loop count"));
                    self.report
                        .fact(self.file, PICTURES, "Animation loop count", json!(loops));
                    self.report.fact(
                        self.file,
                        PICTURES,
                        "Animation background RGBA",
                        json!([red, green, blue, alpha]),
                    );
                }
                b"ANMF" if animation => {
                    frames += 1;
                    let canvas = header.as_ref().expect("animation requires VP8X").canvas;
                    duration += u64::from(self.frame(chunk, canvas, frames, duration)?);
                }
                b"ANIM" | b"ANMF" => return Err(Issue::WebpAnimationInvalid),
                b"VP8 " | b"VP8L" | b"ALPH" if !animated => image.read(chunk)?,
                b"VP8 " | b"VP8L" | b"ALPH" => return Err(Issue::WebpAnimationInvalid),
                _ => {}
            }
        }
        if animated {
            if !animation || frames == 0 {
                return Err(Issue::WebpAnimationInvalid);
            }
            self.report
                .fact(self.file, PICTURES, "Animation frame count", json!(frames));
            self.report.metric(
                self.file,
                PICTURES,
                "Animation duration in milliseconds",
                json!(duration),
            );
        } else {
            let picture = image.picture.as_ref().ok_or(Issue::WebpImageInvalid)?;
            let canvas = header.as_ref().map_or(picture.size, |header| header.canvas);
            if picture.size != canvas
                || header.is_none() && (image.alpha.is_some() || color_profile)
            {
                return Err(Issue::WebpImageInvalid);
            }
            if header.is_none() {
                self.report
                    .fact(self.file, PICTURES, "Canvas dimensions", json!(canvas));
            }
            let id = self.resource(self.file, "Still image", "WebP image", &picture.chunk.range)?;
            self.image_payloads(&id, "webp-still", &image)?;
        }
        Ok(())
    }

    fn frame(
        &mut self,
        chunk: &Chunk<'data>,
        canvas: [u32; 2],
        number: usize,
        start: u64,
    ) -> Result<u32, Issue> {
        let header = chunk.payload.get(..16).ok_or(Issue::WebpFrameInvalid)?;
        let position = [u24(header, 0) * 2, u24(header, 3) * 2];
        let size = [u24(header, 6) + 1, u24(header, 9) + 1];
        if (0..2).any(|axis| position[axis] + size[axis] > canvas[axis]) {
            return Err(Issue::WebpFrameInvalid);
        }
        let duration = u24(header, 12);
        let mut offset = 16;
        let mut image = Image::default();
        let mut parts = Vec::new();
        while offset < chunk.payload.len() {
            self.check_time()?;
            if parts.len() == MAX_BLOCKS {
                return Err(Issue::StructureBlockLimit);
            }
            let child = Chunk::read(chunk.payload, &mut offset, chunk.body_start())
                .ok_or(Issue::WebpFrameInvalid)?;
            if matches!(
                child.kind,
                b"VP8X" | b"ANIM" | b"ANMF" | b"ICCP" | b"EXIF" | b"XMP "
            ) {
                return Err(Issue::WebpFrameInvalid);
            }
            image.read(&child).map_err(|_| Issue::WebpFrameInvalid)?;
            parts.push(child);
        }
        if image
            .picture
            .as_ref()
            .is_none_or(|picture| picture.size != size)
        {
            return Err(Issue::WebpFrameInvalid);
        }
        let id = self.resource(
            self.file,
            &format!("Frame {number}"),
            "WebP frame",
            &chunk.range,
        )?;
        for child in &parts {
            if !self.report.block(
                &id,
                &String::from_utf8_lossy(child.kind),
                child.range.start,
                child.range.len(),
            ) {
                return Err(Issue::StructureBlockLimit);
            }
        }
        self.report.fact(
            &id,
            PICTURES,
            "Frame rectangle",
            json!({"x": position[0], "y": position[1], "size": size}),
        );
        self.report.fact(
            &id,
            PICTURES,
            "Frame duration in milliseconds",
            json!(duration),
        );
        self.report
            .metric(&id, PICTURES, "Frame start in milliseconds", json!(start));
        self.report.fact(
            &id,
            PICTURES,
            "Frame blend",
            json!(if header[15] & 2 == 0 {
                "Alpha blend"
            } else {
                "Replace rectangle"
            }),
        );
        self.report.fact(
            &id,
            PICTURES,
            "Frame disposal",
            json!(if header[15] & 1 == 0 {
                "Keep canvas"
            } else {
                "Clear frame to background"
            }),
        );
        self.image_payloads(&id, &format!("webp-frame-{number}"), &image)?;
        Ok(duration)
    }

    fn image_payloads(&mut self, id: &str, label: &str, image: &Image<'data>) -> Result<(), Issue> {
        let picture = image.picture.as_ref().ok_or(Issue::WebpImageInvalid)?;
        let codec = if picture.chunk.kind == b"VP8 " {
            "VP8"
        } else {
            "VP8L"
        };
        let data_id = self.resource(id, "Image bitstream", codec, &picture.chunk.range)?;
        self.report
            .fact(&data_id, PICTURES, "Coded dimensions", json!(picture.size));
        self.report.fact(
            &data_id,
            PICTURES,
            "Embedded alpha hint",
            json!(picture.alpha_hint),
        );
        self.payload(
            &data_id,
            format!("{label}-{}.bin", codec.to_ascii_lowercase()),
            picture.chunk.payload,
        );
        if let Some(alpha) = &image.alpha {
            let alpha_id = self.resource(id, "Separate alpha", "WebP alpha", &alpha.range)?;
            self.payload(&alpha_id, format!("{label}-alpha.bin"), alpha.payload);
        }
        Ok(())
    }

    fn resource(
        &mut self,
        parent: &str,
        name: &str,
        kind: &str,
        range: &Range<usize>,
    ) -> Result<String, Issue> {
        if self.report.resources.len() >= MAX_BLOCKS {
            return Err(Issue::StructureBlockLimit);
        }
        let id = format!("{}:webp:{}", self.file, self.report.resources.len());
        self.report.resources.push(StructureResource {
            id: id.clone(),
            name: name.into(),
            kind: kind.into(),
            offset: range.start,
            bytes: range.len(),
            visible: None,
        });
        self.report.relationships.push(Relationship {
            from: parent.into(),
            to: id.clone(),
            kind: "contains".into(),
            role: None,
        });
        Ok(id)
    }

    fn payload(&mut self, from: &str, name: String, bytes: &'data [u8]) {
        let index = self.members.add_borrowed(name, bytes);
        self.members.references.insert(index, vec![from.into()]);
    }

    fn check_time(&self) -> Result<(), Issue> {
        if Instant::now() >= self.deadline {
            Err(Issue::InspectionTimeout)
        } else {
            Ok(())
        }
    }
}

struct Extended {
    canvas: [u32; 2],
    animated: bool,
    alpha: bool,
}

fn extended(bytes: &[u8]) -> Option<Extended> {
    if bytes.len() != 10 {
        return None;
    }
    let canvas = [u24(bytes, 4) + 1, u24(bytes, 7) + 1];
    canvas[0].checked_mul(canvas[1])?;
    Some(Extended {
        canvas,
        animated: bytes[0] & ANIMATED != 0,
        alpha: bytes[0] & 0x10 != 0,
    })
}

fn u24(bytes: &[u8], offset: usize) -> u32 {
    let [a, b, c] = le(bytes, offset).expect("validated field");
    u32::from_le_bytes([a, b, c, 0])
}

struct Picture<'a> {
    chunk: Chunk<'a>,
    size: [u32; 2],
    alpha_hint: bool,
}

#[derive(Default)]
struct Image<'a> {
    picture: Option<Picture<'a>>,
    alpha: Option<Chunk<'a>>,
}

impl<'a> Image<'a> {
    fn read(&mut self, chunk: &Chunk<'a>) -> Result<(), Issue> {
        match chunk.kind {
            b"ALPH"
                if self.alpha.is_none() && self.picture.is_none() && chunk.payload.len() > 1 =>
            {
                self.alpha = Some(chunk.clone());
            }
            b"VP8 " | b"VP8L"
                if self.picture.is_none() && (chunk.kind == b"VP8 " || self.alpha.is_none()) =>
            {
                let (size, alpha_hint) =
                    coded_dimensions(chunk.kind, chunk.payload).ok_or(Issue::WebpImageInvalid)?;
                self.picture = Some(Picture {
                    chunk: chunk.clone(),
                    size,
                    alpha_hint,
                });
            }
            b"VP8 " | b"VP8L" | b"ALPH" => return Err(Issue::WebpImageInvalid),
            _ => {}
        }
        Ok(())
    }
}

fn coded_dimensions(kind: &[u8; 4], data: &[u8]) -> Option<([u32; 2], bool)> {
    match kind {
        b"VP8 "
            if data.len() > 10 && data[0] & 1 == 0 && data.get(3..6) == Some(b"\x9d\x01\x2a") =>
        {
            let size = [6, 8].map(|offset| {
                u32::from(u16::from_le_bytes(le(data, offset).expect("VP8 dimension")) & 0x3fff)
            });
            (size[0] != 0 && size[1] != 0).then_some((size, false))
        }
        b"VP8L" if data.len() > 5 && data[0] == 0x2f => {
            let packed = u32::from_le_bytes(le(data, 1)?);
            (packed >> 29 == 0).then_some((
                [(packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1],
                packed & (1 << 28) != 0,
            ))
        }
        _ => None,
    }
}
