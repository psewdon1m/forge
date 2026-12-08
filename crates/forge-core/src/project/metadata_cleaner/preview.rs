use std::collections::BTreeMap;

use serde::Serialize;

use super::{CleanerMode, CleanerOptions, leaf_limit, verified_archive};
use crate::{AssetFormat, project::SourceFile};

pub(super) const SIGNATURE_WARNING: &str =
    "Original signatures and embedded C2PA Content Credentials are not carried into rebuilt files.";
pub(super) const CONTENT_SCOPE: &str =
    "Retained visible or audible content may still contain private information.";

#[derive(Clone, Copy)]
pub(super) struct Impact {
    pub output: &'static str,
    pub excluded: &'static str,
    pub preserved: &'static str,
    warning: &'static str,
}

pub(super) const ANIMATION_PDF: Impact = Impact {
    output: "Image-only PDF",
    excluded: "Source metadata, playback timing and looping, compressed frame data and transparency",
    preserved: "Every verified displayed state in order, including a separate APNG default image when present",
    warning: "Displayed states become PDF pages. Playback timing and looping are lost.",
};

pub(super) const STILL_RASTER: Impact = Impact {
    output: "PNG",
    excluded: "Source metadata, auxiliary resources and embedded previews",
    preserved: "Supported visible pixels on an opaque background",
    warning: "Transparency is flattened. Color and orientation transforms may affect the render.",
};

pub(super) const VERIFIED_ANIMATION: Impact = Impact {
    output: "APNG",
    excluded: "Source metadata, original compressed frame data and transparency",
    preserved: "Every verified displayed state, exact frame delays, full play count and any separate poster",
    warning: "Verified APNG preserves playback settings and uses an opaque canvas.",
};

pub(super) fn planned_impact(
    format: Option<AssetFormat>,
    options: CleanerOptions,
) -> Option<Impact> {
    if options.animation_enabled {
        match format {
            Some(AssetFormat::Gif) => return Some(VERIFIED_ANIMATION),
            Some(AssetFormat::Png | AssetFormat::Webp) => {
                return Some(Impact {
                    output: "PNG or APNG",
                    ..VERIFIED_ANIMATION
                });
            }
            _ => {}
        }
    }
    impact(format)
}

fn impact(format: Option<AssetFormat>) -> Option<Impact> {
    use AssetFormat::*;
    let (output, excluded, preserved, warning) = match format? {
        Svg | Svgz => return Some(STILL_RASTER),
        Jpeg => (
            "PNG",
            "Source metadata, the original ICC profile, embedded previews and any HDR gain map",
            "Visible SDR pixels with EXIF orientation applied and supported RGB ICC color converted to sRGB",
            "EXIF orientation is applied to the pixels. Supported embedded RGB ICC profiles are converted to sRGB. With a supported gain map, the alternate HDR rendition is lost.",
        ),
        Heic | Avif => (
            "PNG",
            "Container metadata and original coded data",
            "One supported opaque picture rendered to SDR, including eligible grids",
            "Supported 10-bit PQ and HLG HDR is tone-mapped to 8-bit SDR. Highlights and wide-gamut colors can change.",
        ),
        Gif => return Some(ANIMATION_PDF),
        Png | Webp => (
            "PNG or image-only PDF",
            "Source metadata and original container data",
            "The visible still image or the ordered displayed states",
            "Animated inputs become PDF pages and lose playback timing and looping. Transparency is flattened.",
        ),
        Tiff => (
            "PNG or image-only PDF",
            "Source tags and non-rendered image structures",
            "Supported 8-bit and 16-bit pages rendered as SDR",
            "One page becomes PNG. Multiple pages become PDF. Output uses 8-bit pixels.",
        ),
        Raw => (
            "PNG",
            "Sensor values, camera metadata and embedded previews",
            "An SDR rendering of the primary sensor image",
            "RAW fidelity is lost. Large images may be reduced.",
        ),
        Psd | Psb => (
            "PNG",
            "Editable layers, masks, resources and smart objects",
            "The saved visible composite",
            "Only the saved composite is rendered. Supported transparency is flattened on white. Editable layers are lost.",
        ),
        Exr => (
            "PNG",
            "Source attributes, embedded previews and HDR sample precision",
            "One supported linear Rec.709 RGB image rendered to sRGB",
            "Values outside the SDR range are clipped. Other color spaces and additional channels require a different profile.",
        ),
        Pdf | Docx | Xlsx | Pptx | Odt | Txt | Csv | Tsv | Md | Json => (
            "Image-only PDF",
            "Searchable text layers, editable parts, attachments and active content",
            "Supported visible pages rendered as pixels",
            "Text search and editing are lost. Embedded items are retained only as visible page pixels.",
        ),
        Obj => (
            "GLB",
            "Source comments, object and group names, and unreferenced vertices",
            "Supported static geometry, authored normals, UVs and group boundaries",
            "External materials and unsupported statements block verification. Coordinates are kept without inferring the source unit.",
        ),
        Fbx => (
            "GLB",
            "Source object labels, creator information and unused FBX data",
            "Supported static polygons, local transforms, normals and UVs",
            "Requires supported binary FBX geometry. External materials, animation and unsupported transforms block verification.",
        ),
        Usd => (
            "GLB",
            "Source prim names, documentation, asset metadata and the USD container",
            "Supported static polygons, local transforms, normals and UVs",
            "Requires OpenUSD and a single self-contained layer. Composition, additional package members, materials and animation block verification.",
        ),
        Gltf | Glb => (
            "GLB",
            "Source names, application extras and unused buffer bytes",
            "Supported static geometry, scene structure and opaque textures",
            "Requires a supported self-contained static scene.",
        ),
        Wav | Flac | Mp3 | Aac | M4a => (
            "WAV",
            "Container tags and attached covers",
            "Verified mono or stereo PCM audio samples",
            "Attached artwork is lost. A continuous supported audio track is required.",
        ),
        Mp4 | Mov | Mkv | Webm => (
            "MKV",
            "Container tags, chapters, attachments and approved auxiliary tracks",
            "Verified SDR video frames and supported PCM audio samples",
            "Video is re-encoded. Only supported frame timing and track layouts can be rebuilt.",
        ),
        Zip => (
            "ZIP",
            "Original member names, folder layout, dates, comments and archive attributes",
            "Verified rebuilt members in the original nested ZIP boundaries",
            "Members get neutral names and may change format. Encrypted or unsupported members can block publication.",
        ),
        _ => return None,
    };
    Some(Impact {
        output,
        excluded,
        preserved,
        warning,
    })
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct FormatPlan {
    input: &'static str,
    output: Option<&'static str>,
    warning: Option<&'static str>,
    candidates: usize,
    blocked: usize,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    reasons: BTreeMap<&'static str, usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plan {
    candidates: usize,
    blocked: usize,
    known_input_bytes: u64,
    verified_batch_limit: u64,
    formats: Vec<FormatPlan>,
}

pub(super) fn plan(files: &[SourceFile], unavailable: usize, options: CleanerOptions) -> Plan {
    let mut formats = BTreeMap::new();
    let mut candidates = 0;
    let mut blocked = unavailable;
    let mut known_input_bytes = 0u64;
    if unavailable != 0 {
        formats.insert(
            "Unavailable",
            FormatPlan {
                input: "Unavailable",
                blocked: unavailable,
                reasons: BTreeMap::from([("Source unavailable", unavailable)]),
                ..Default::default()
            },
        );
    }
    for file in files {
        known_input_bytes = known_input_bytes.saturating_add(file.bytes());
        let format = file.format();
        let input = format.map_or("Unknown", AssetFormat::suffix);
        let planned = planned_impact(format, options);
        let row = formats.entry(input).or_insert_with(|| FormatPlan {
            input,
            output: planned.map(|impact| impact.output),
            warning: planned.map(|impact| impact.warning),
            ..Default::default()
        });
        let reason = match format {
            Some(AssetFormat::Zip) if !options.zip_enabled => Some("ZIP rebuild is disabled"),
            Some(AssetFormat::Zip) if file.bytes() > verified_archive::MAX_SOURCE => {
                Some("Input exceeds the ZIP size limit")
            }
            Some(AssetFormat::Zip) => None,
            Some(format) => match leaf_limit(format) {
                Some(limit) if file.bytes() > limit => Some("Input exceeds the format size limit"),
                Some(_) => None,
                None => Some("No verified output profile"),
            },
            None => Some("Unidentified input format"),
        };
        if let Some(reason) = reason {
            row.blocked += 1;
            blocked += 1;
            *row.reasons.entry(reason).or_default() += 1;
        } else {
            row.candidates += 1;
            candidates += 1;
        }
        if format == Some(AssetFormat::Zip) && options.mode == CleanerMode::Uncompromising {
            row.warning = Some(
                "Every member must be rebuilt and verified. A skipped member blocks this ZIP.",
            );
        }
    }
    Plan {
        candidates,
        blocked,
        known_input_bytes,
        verified_batch_limit: super::receipts::MAX_RELEASE_BYTES,
        formats: formats.into_values().collect(),
    }
}
