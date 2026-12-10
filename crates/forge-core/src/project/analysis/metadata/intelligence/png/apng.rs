use std::{io::Cursor, ops::Range, time::Instant};

use flate2::Crc;
use serde_json::json;

use super::{Chunk, Inventory, SIGNATURE};
use crate::project::analysis::metadata::intelligence::{
    MAX_ARTIFACTS, MAX_BLOCKS, MAX_MEMBER, Relationship, Status, StructureResource,
    issues::StructureIssue as Issue, structures::le,
};

const LAYOUT: &str = "APNG frame layout";
const IMAGES: &str = "APNG image representations";

#[derive(Default)]
pub(super) struct Scan {
    seen_animation: bool,
    header: Option<[u8; 13]>,
    colors: Vec<Range<usize>>,
    control: Option<Animation>,
    frames: Vec<Frame>,
    default_image: ImageData,
    sequence: u32,
    issue: Option<Issue>,
}

struct Animation {
    frame_count: u32,
    plays: u32,
}

struct Frame {
    control: Range<usize>,
    dimensions: [u32; 2],
    origin: [u32; 2],
    delay: [u16; 2],
    blend: u8,
    dispose: u8,
    uses_idat: bool,
    data: ImageData,
}

#[derive(Default)]
struct ImageData {
    ranges: Vec<Range<usize>>,
    compressed_bytes: usize,
}

impl ImageData {
    fn push(&mut self, range: Range<usize>) {
        self.compressed_bytes += range.len();
        self.ranges.push(range);
    }
}

impl Scan {
    pub(super) fn identify(&mut self, kind: &[u8; 4]) {
        self.seen_animation |= matches!(kind, b"acTL" | b"fcTL" | b"fdAT");
    }

    pub(super) fn record(&mut self, chunk: &Chunk<'_>, seen_idat: bool) {
        match chunk.kind {
            b"IHDR" => self.header = chunk.payload.try_into().ok(),
            b"PLTE" | b"tRNS" | b"cHRM" | b"gAMA" | b"iCCP" | b"sRGB" | b"cICP" if !seen_idat => {
                self.colors.push(chunk.offset..chunk.end);
            }
            b"IDAT" => self.default_image.push(chunk.offset + 8..chunk.end - 4),
            b"acTL" | b"fcTL" | b"fdAT" if self.issue.is_none() => {
                self.issue = self.animation_chunk(chunk, seen_idat).err();
            }
            _ => {}
        }
    }

    fn animation_chunk(&mut self, chunk: &Chunk<'_>, seen_idat: bool) -> Result<(), Issue> {
        let data = chunk.payload;
        if chunk.kind == b"acTL" {
            if self.control.is_some() || seen_idat || data.len() != 8 {
                return Err(Issue::ApngControlInvalid);
            }
            let frame_count = number(data, 0);
            if frame_count == 0 {
                return Err(Issue::ApngFrameCountInvalid);
            }
            self.control = Some(Animation {
                frame_count,
                plays: number(data, 4),
            });
            return Ok(());
        }

        if self.control.is_none() {
            return Err(Issue::ApngControlInvalid);
        }
        if chunk.kind == b"fcTL" {
            if data.len() != 26 {
                return Err(Issue::ApngControlInvalid);
            }
            self.sequence(data)?;
            if self
                .frames
                .last()
                .is_some_and(|frame| self.image_data(frame).compressed_bytes == 0)
            {
                return Err(Issue::ApngFrameDataInvalid);
            }
            let [width, height, x, y] = [4, 8, 12, 16].map(|offset| number(data, offset));
            let canvas = self.canvas().ok_or(Issue::ApngGeometryInvalid)?;
            if width == 0
                || height == 0
                || x.checked_add(width).is_none_or(|end| end > canvas[0])
                || y.checked_add(height).is_none_or(|end| end > canvas[1])
                || !seen_idat && ([width, height] != canvas || [x, y] != [0, 0])
            {
                return Err(Issue::ApngGeometryInvalid);
            }
            if data[24] > 2 || data[25] > 1 {
                return Err(Issue::ApngControlInvalid);
            }
            self.frames.push(Frame {
                control: chunk.offset..chunk.end,
                dimensions: [width, height],
                origin: [x, y],
                delay: [20, 22]
                    .map(|offset| u16::from_be_bytes(le(data, offset).expect("APNG delay field"))),
                dispose: data[24],
                blend: data[25],
                uses_idat: !seen_idat,
                data: ImageData::default(),
            });
            return Ok(());
        }

        self.sequence(data)?;
        let frame = self
            .frames
            .last_mut()
            .filter(|frame| seen_idat && !frame.uses_idat)
            .ok_or(Issue::ApngFrameDataInvalid)?;
        frame.data.push(chunk.offset + 12..chunk.end - 4);
        Ok(())
    }

    fn sequence(&mut self, data: &[u8]) -> Result<(), Issue> {
        if le(data, 0).map(u32::from_be_bytes) != Some(self.sequence) {
            return Err(Issue::ApngSequenceInvalid);
        }
        self.sequence += 1;
        Ok(())
    }

    fn canvas(&self) -> Option<[u32; 2]> {
        let header = self.header.as_ref()?;
        let dimensions = [number(header, 0), number(header, 4)];
        dimensions
            .into_iter()
            .all(|value| (1..=i32::MAX as u32).contains(&value))
            .then_some(dimensions)
    }

    fn image_data<'a>(&'a self, frame: &'a Frame) -> &'a ImageData {
        if frame.uses_idat {
            &self.default_image
        } else {
            &frame.data
        }
    }

    fn finished(&self) -> Result<&Animation, Issue> {
        if let Some(issue) = self.issue {
            return Err(issue);
        }
        let control = self.control.as_ref().ok_or(Issue::ApngControlInvalid)?;
        if control.frame_count as usize != self.frames.len() {
            return Err(Issue::ApngFrameCountInvalid);
        }
        if self.default_image.compressed_bytes == 0
            || self
                .frames
                .iter()
                .any(|frame| self.image_data(frame).compressed_bytes == 0)
        {
            return Err(Issue::ApngFrameDataInvalid);
        }
        Ok(control)
    }

    pub(super) fn report(&self, png: &mut Inventory<'_, '_>, source: &[u8], envelope: Status) {
        if !self.seen_animation {
            return;
        }
        if !matches!(envelope, Status::Complete | Status::Partial) {
            png.report.coverage(png.file, LAYOUT, envelope);
            png.report.coverage(png.file, IMAGES, Status::Unavailable);
            return;
        }
        let Some(canvas) = self.canvas() else {
            png.report.coverage(png.file, LAYOUT, Status::Malformed);
            png.report
                .structure_issue(png.file, LAYOUT, Issue::ApngGeometryInvalid);
            png.report.coverage(png.file, IMAGES, Status::Unavailable);
            return;
        };
        let layout = self.finished();
        png.report.coverage(
            png.file,
            LAYOUT,
            layout
                .as_ref()
                .map_or_else(|issue| issue.status(), |_| Status::Complete),
        );
        if let Err(issue) = layout {
            png.report.structure_issue(png.file, LAYOUT, issue);
        }

        let mut exporter = Export {
            decoded_remaining: png.remaining,
            png,
            source,
            header: self.header.expect("validated APNG canvas"),
            colors: &self.colors,
            exported: 0,
            first_issue: None,
        };
        if let Ok(control) = layout {
            let poster = self.frames.first().is_some_and(|frame| !frame.uses_idat);
            exporter.png.report.fact(
                exporter.png.file,
                LAYOUT,
                "Canvas dimensions",
                json!(canvas),
            );
            exporter.png.report.fact(
                exporter.png.file,
                LAYOUT,
                "Verified frame count",
                json!(self.frames.len()),
            );
            exporter.png.report.fact(
                exporter.png.file,
                LAYOUT,
                "Animation plays",
                json!(control.plays),
            );
            exporter.png.report.fact(
                exporter.png.file,
                LAYOUT,
                "Separate default image",
                json!(poster),
            );
            if poster {
                exporter.image(
                    "Default image",
                    "APNG default image",
                    "apng-default-image.png",
                    canvas,
                    &self.default_image,
                    None,
                );
            }
            for (index, frame) in self.frames.iter().enumerate() {
                let name = format!("Frame {}", index + 1);
                exporter.image(
                    &name,
                    "APNG frame",
                    &format!("apng-frame-{}-rectangle.png", index + 1),
                    frame.dimensions,
                    self.image_data(frame),
                    Some((index, frame)),
                );
            }
        } else if self.default_image.compressed_bytes != 0 {
            exporter.image(
                "Default image",
                "APNG default image",
                "apng-default-image.png",
                canvas,
                &self.default_image,
                None,
            );
        }
        exporter.finish(layout.is_ok());
    }
}

struct Export<'a, 'b, 'c> {
    png: &'a mut Inventory<'b, 'c>,
    source: &'a [u8],
    header: [u8; 13],
    colors: &'a [Range<usize>],
    decoded_remaining: usize,
    exported: usize,
    first_issue: Option<Issue>,
}

impl Export<'_, '_, '_> {
    fn image(
        &mut self,
        name: &str,
        kind: &str,
        asset_name: &str,
        size: [u32; 2],
        data: &ImageData,
        frame: Option<(usize, &Frame)>,
    ) {
        let source_range = if let Some((_, frame)) = frame {
            frame.control.clone()
        } else {
            data.ranges.first().expect("nonempty default image").start - 8
                ..data.ranges.last().expect("nonempty default image").end + 4
        };
        let id = match self.resource(name, kind, source_range) {
            Ok(id) => id,
            Err(issue) => {
                if self.first_issue != Some(issue) {
                    self.record_issue(self.png.file, issue);
                }
                return;
            }
        };
        self.png
            .report
            .fact(&id, LAYOUT, "Image dimensions", json!(size));
        self.png.report.fact(
            &id,
            LAYOUT,
            "Compressed bytes",
            json!(data.compressed_bytes),
        );
        self.png.report.fact(
            &id,
            LAYOUT,
            "Compressed payload ranges",
            json!(
                data.ranges
                    .iter()
                    .map(|range| json!({"offset": range.start, "bytes": range.len()}))
                    .collect::<Vec<_>>()
            ),
        );

        if let Some((index, frame)) = frame {
            let [numerator, denominator] = frame.delay;
            let effective = if denominator == 0 { 100 } else { denominator };
            self.png.report.fact(
                &id,
                LAYOUT,
                "Frame rectangle",
                json!({"x": frame.origin[0], "y": frame.origin[1], "size": size}),
            );
            self.png
                .report
                .fact(&id, LAYOUT, "Default image data", json!(frame.uses_idat));
            self.png
                .report
                .fact(&id, LAYOUT, "Stored delay fraction", json!(frame.delay));
            self.png.report.metric(
                &id,
                LAYOUT,
                "Effective delay in seconds",
                json!([numerator, effective]),
            );
            self.png.report.fact(
                &id,
                LAYOUT,
                "Frame blend",
                json!(if frame.blend == 0 {
                    "Replace rectangle"
                } else {
                    "Alpha blend"
                }),
            );
            let disposal = match (index, frame.dispose) {
                (_, 0) => "Keep canvas",
                (_, 1) | (0, 2) => "Clear rectangle",
                _ => "Restore previous canvas",
            };
            self.png
                .report
                .fact(&id, LAYOUT, "Stored disposal method", json!(frame.dispose));
            self.png
                .report
                .metric(&id, LAYOUT, "Effective frame disposal", json!(disposal));
        }

        match self.reconstruct(size, data) {
            Ok(bytes) => {
                self.png.remaining -= bytes.len();
                self.png
                    .members
                    .references
                    .insert(self.png.members.entries.len(), vec![id]);
                self.png.members.add_extracted(asset_name, Ok(bytes));
                self.exported += 1;
            }
            Err(issue) => self.record_issue(&id, issue),
        }
    }

    fn reconstruct(&mut self, size: [u32; 2], image: &ImageData) -> Result<Vec<u8>, Issue> {
        if Instant::now() >= self.png.deadline {
            return Err(Issue::InspectionTimeout);
        }
        if self.png.report.artifacts.len() + self.png.members.entries.len() >= MAX_ARTIFACTS {
            return Err(Issue::ArtifactCountLimit);
        }
        let length = SIGNATURE.len()
            + 25
            + 12
            + image.compressed_bytes
            + 12 * image.ranges.len()
            + self.colors.iter().map(Range::len).sum::<usize>();
        if length > MAX_MEMBER {
            return Err(Issue::MemberByteLimit);
        }
        if length > self.png.remaining {
            return Err(Issue::TotalExpandedByteLimit);
        }
        let mut header = self.header;
        for (field, value) in header[..8].chunks_exact_mut(4).zip(size) {
            field.copy_from_slice(&value.to_be_bytes());
        }
        let mut out = Vec::with_capacity(length);
        out.extend_from_slice(SIGNATURE);
        write_chunk(&mut out, b"IHDR", &header);
        for range in self.colors {
            out.extend_from_slice(&self.source[range.clone()]);
        }
        for range in &image.ranges {
            write_chunk(&mut out, b"IDAT", &self.source[range.clone()]);
        }
        write_chunk(&mut out, b"IEND", &[]);

        let decoder = ::png::Decoder::new_with_limits(
            Cursor::new(&out),
            ::png::Limits {
                bytes: 2 * MAX_MEMBER,
            },
        );
        let mut reader = decoder.read_info().map_err(decode_issue)?;
        let size = reader
            .output_buffer_size()
            .ok_or(Issue::DecodedOutputLimit)?;
        if size > MAX_MEMBER {
            return Err(Issue::DecodedOutputLimit);
        }
        if size > self.decoded_remaining {
            return Err(Issue::TotalExpandedByteLimit);
        }
        self.decoded_remaining -= size;
        reader
            .next_frame(&mut vec![0; size])
            .map_err(decode_issue)?;
        reader.finish().map_err(decode_issue)?;
        if Instant::now() >= self.png.deadline {
            return Err(Issue::InspectionTimeout);
        }
        Ok(out)
    }

    fn resource(&mut self, name: &str, kind: &str, range: Range<usize>) -> Result<String, Issue> {
        if self.png.report.resources.len() >= MAX_BLOCKS {
            return Err(Issue::StructureBlockLimit);
        }
        let id = format!("{}:apng:{}", self.png.file, self.png.report.resources.len());
        self.png.report.resources.push(StructureResource {
            id: id.clone(),
            name: name.into(),
            kind: kind.into(),
            offset: range.start,
            bytes: range.len(),
            visible: None,
        });
        self.png.report.relationships.push(Relationship {
            from: self.png.file.into(),
            to: id.clone(),
            kind: "contains".into(),
            role: None,
        });
        Ok(id)
    }

    fn record_issue(&mut self, file: &str, issue: Issue) {
        self.first_issue.get_or_insert(issue);
        self.png.report.structure_issue(file, IMAGES, issue);
    }

    fn finish(&mut self, layout_complete: bool) {
        let status = match (layout_complete, self.exported, self.first_issue) {
            (true, _, None) => Status::Complete,
            (_, 0, Some(issue)) => issue.status(),
            (_, 0, None) => Status::Unavailable,
            _ => Status::Partial,
        };
        self.png.report.coverage(self.png.file, IMAGES, status);
        self.png.report.coverage(
            self.png.file,
            "APNG composed animation",
            Status::Unsupported,
        );
    }
}

fn decode_issue(error: ::png::DecodingError) -> Issue {
    if matches!(error, ::png::DecodingError::LimitsExceeded) {
        Issue::DecodedOutputLimit
    } else {
        Issue::ApngFrameDecodeInvalid
    }
}

fn number(bytes: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes(le(bytes, offset).expect("validated APNG field"))
}

fn write_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc = Crc::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(&crc.sum().to_be_bytes());
}
