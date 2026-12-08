use super::{
    Confidence, ForensicReport, Kind, comparison::rgb_over_white, digest, image_reader, json,
};
use crate::{
    AssetFormat,
    project::{
        analysis::metadata::intelligence::{
            Status,
            png::{self, ExifThumbnail},
        },
        privacy::jpeg,
    },
};
use image::{DynamicImage, ImageDecoder, RgbaImage, imageops::FilterType, metadata::Orientation};

const CHECK: &str = "EXIF thumbnail appearance";
pub(super) const SOURCE_LIMIT: usize = 8 * 1024 * 1024;
const THUMBNAIL_LIMIT: usize = 4 * 1024 * 1024;
const PIXEL_LIMIT: u64 = 8 * 1024 * 1024;
const SAMPLE_SIDE: u32 = 32;

pub(super) fn compare(report: &mut ForensicReport, kind: Option<Kind>, bytes: &[u8]) {
    let format = match kind {
        Some(Kind::Jpeg) => AssetFormat::Jpeg,
        Some(Kind::Png) => AssetFormat::Png,
        _ => return,
    };
    if bytes.len() > SOURCE_LIMIT {
        report.check(
            CHECK,
            "limit",
            "The input exceeds the bounded EXIF thumbnail comparison size.",
        );
        return;
    }
    let range = thumbnail_range(kind, bytes, true);
    let preview_span = match range {
        Ok(Some(preview_span)) => preview_span,
        Ok(None) => {
            report.check(
                CHECK,
                "complete",
                "The supported EXIF image structure declares no JPEG thumbnail.",
            );
            return;
        }
        Err(status) => {
            unavailable(report, status);
            return;
        }
    };
    if preview_span.needs_alignment {
        report.check(
            CHECK,
            "partial",
            "The thumbnail has an explicit non-default orientation.",
        );
        return;
    }
    let range = preview_span.range;
    let thumbnail = &bytes[range.clone()];
    let (primary, preview) = match (
        Raster::read(bytes, format),
        Raster::read(thumbnail, AssetFormat::Jpeg),
    ) {
        (Ok(primary), Ok(preview)) => (primary, preview),
        (Err(status), _) | (_, Err(status)) => {
            unavailable(report, status);
            return;
        }
    };
    if primary.orientation != Orientation::NoTransforms
        || preview.orientation != Orientation::NoTransforms
    {
        report.check(
            CHECK,
            "partial",
            "The thumbnail and primary orientation require a separate alignment check.",
        );
        return;
    }
    if primary.profile != preview.profile {
        report.check(
            CHECK,
            "partial",
            "The thumbnail and primary have different color profile declarations.",
        );
        return;
    }
    let primary_dimensions = primary.dimensions;
    let embedded_dimensions = preview.dimensions;
    let a = u64::from(primary_dimensions[0]) * u64::from(embedded_dimensions[1]);
    let b = u64::from(embedded_dimensions[0]) * u64::from(primary_dimensions[1]);
    if a.abs_diff(b) * 100 > a.max(b) * 2 {
        report.check(
            CHECK,
            "partial",
            "Different image aspect ratios require a separate crop or composition check.",
        );
        return;
    }
    let metrics = difference(&primary.sample, &preview.sample);
    report.check(
        CHECK,
        "complete",
        "Compared bounded, same-aspect representations on a common pixel grid.",
    );
    if metrics.mean_delta >= 90 && metrics.changed >= SAMPLE_SIDE * SAMPLE_SIDE / 16 {
        report.finding(
            "alternateThumbnailAppearance",
            "Embedded EXIF thumbnail differs from the primary image",
            Confidence::Hypothesis,
            "Decoded primary image and embedded EXIF thumbnail",
            json!({
                "primaryDimensions": primary_dimensions,
                "thumbnailDimensions": embedded_dimensions,
                "thumbnailOffset": range.start,
                "thumbnailBytes": range.len(),
                "thumbnailSha256": digest(thumbnail),
                "comparison": {
                    "grid": [SAMPLE_SIDE, SAMPLE_SIDE],
                    "changedSamples": metrics.changed,
                    "sampleCount": SAMPLE_SIDE * SAMPLE_SIDE,
                    "meanRgbDeltaPerMille": metrics.mean_delta,
                    "background": "White",
                },
            }),
        );
    }
}

fn thumbnail_range(
    kind: Option<Kind>,
    bytes: &[u8],
    appearance: bool,
) -> Result<Option<ExifThumbnail>, Status> {
    match kind {
        Some(Kind::Jpeg) => jpeg_thumbnail_range(bytes),
        Some(Kind::Png) => png::exif_thumbnail_range(bytes, THUMBNAIL_LIMIT, appearance),
        _ => Err(Status::Unsupported),
    }
}

pub(super) fn thumbnail_bytes(kind: Option<Kind>, bytes: &[u8]) -> Result<Option<&[u8]>, Status> {
    Ok(thumbnail_range(kind, bytes, false)?.map(|span| &bytes[span.range]))
}

pub(super) fn validate_thumbnail(bytes: &[u8]) -> Result<(), Status> {
    Raster::read(bytes, AssetFormat::Jpeg).map(|_| ())
}

fn jpeg_thumbnail_range(bytes: &[u8]) -> Result<Option<ExifThumbnail>, Status> {
    let mut exif = None;
    let mut ambiguous = false;
    let end = jpeg::scan(bytes, |segment| {
        if segment.code == 0xe1
            && let Some(tiff) = segment.payload.strip_prefix(b"Exif\0\0")
        {
            let offset = segment.span.end - tiff.len();
            if exif.replace((offset, tiff)).is_some() {
                ambiguous = true;
            }
        }
        Some(())
    });
    if end.is_none() || ambiguous {
        return Err(Status::Malformed);
    }
    exif.map_or(Ok(None), |(offset, data)| {
        png::exif_thumbnail(data, THUMBNAIL_LIMIT).map(|item| item.map(|item| item.at(offset)))
    })
}

fn unavailable(report: &mut ForensicReport, status: Status) {
    let (state, detail) = match status {
        Status::Limit => (
            "limit",
            "The input or decoded representation exceeded the thumbnail comparison budget.",
        ),
        Status::Unsupported => (
            "unsupported",
            "The embedded image or presentation is outside the supported EXIF thumbnail comparison.",
        ),
        _ => (
            "partial",
            "The declared EXIF thumbnail or primary representation could not be checked.",
        ),
    };
    report.check(CHECK, state, detail);
}

struct Raster {
    dimensions: [u32; 2],
    sample: RgbaImage,
    orientation: Orientation,
    profile: Option<String>,
}

impl Raster {
    fn read(bytes: &[u8], format: AssetFormat) -> Result<Self, Status> {
        let mut reader =
            image_reader(std::io::Cursor::new(bytes), format).map_err(|_| Status::Unsupported)?;
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(48 * 1024 * 1024);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().map_err(decode_status)?;
        let (width, height) = decoder.dimensions();
        if u64::from(width) * u64::from(height) > PIXEL_LIMIT {
            return Err(Status::Limit);
        }
        let orientation = decoder.orientation().map_err(decode_status)?;
        let profile = decoder
            .icc_profile()
            .map_err(decode_status)?
            .map(|profile| digest(&profile));
        let sample = DynamicImage::from_decoder(decoder)
            .map_err(decode_status)?
            .resize_exact(SAMPLE_SIDE, SAMPLE_SIDE, FilterType::Triangle)
            .to_rgba8();
        Ok(Self {
            dimensions: [width, height],
            sample,
            orientation,
            profile,
        })
    }
}

fn decode_status(error: image::ImageError) -> Status {
    match error {
        image::ImageError::Limits(_) => Status::Limit,
        image::ImageError::Unsupported(_) => Status::Unsupported,
        _ => Status::Malformed,
    }
}

struct Difference {
    changed: u32,
    mean_delta: u64,
}

fn difference(primary: &RgbaImage, preview: &RgbaImage) -> Difference {
    let mut changed = 0;
    let mut sum = 0_u64;
    for (&a, &b) in primary.pixels().zip(preview.pixels()) {
        let deltas = rgb_over_white(a)
            .into_iter()
            .zip(rgb_over_white(b))
            .map(|(left, right)| left.abs_diff(right));
        let difference: u32 = deltas.sum();
        changed += u32::from(difference >= 3 * 32);
        sum += u64::from(difference);
    }
    let samples = SAMPLE_SIDE * SAMPLE_SIDE;
    Difference {
        changed,
        mean_delta: sum * 1000 / (3 * 255 * u64::from(samples)),
    }
}
