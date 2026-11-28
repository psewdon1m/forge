use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use super::details::{Inspection, Origin};

#[derive(Deserialize)]
pub(super) struct PixelFormats {
    pixel_formats: Vec<PixelFormat>,
}

impl PixelFormats {
    pub(super) fn by_name(self) -> HashMap<String, PixelFormat> {
        self.pixel_formats
            .into_iter()
            .filter(|format| format.flags.hwaccel == 0)
            .map(|format| (format.name.clone(), format))
            .collect()
    }
}

#[derive(Deserialize)]
pub(super) struct PixelFormat {
    name: String,
    nb_components: u8,
    log2_chroma_w: Option<u8>,
    log2_chroma_h: Option<u8>,
    bits_per_pixel: Option<u16>,
    flags: PixelFlags,
    #[serde(default)]
    components: Vec<Component>,
}

#[derive(Deserialize)]
struct PixelFlags {
    rgb: u8,
    alpha: u8,
    hwaccel: u8,
    palette: u8,
}

#[derive(Deserialize)]
struct Component {
    bit_depth: u8,
}

fn tag(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| {
        !text.is_empty() && !matches!(*text, "unknown" | "unspecified" | "reserved" | "N/A")
    })
}

pub(super) fn has_pixel_format(probe: &Value) -> bool {
    probe
        .get("streams")
        .and_then(Value::as_array)
        .is_some_and(|streams| {
            streams.iter().take(128).any(|stream| {
                stream["codec_type"] == "video"
                    && stream
                        .pointer("/disposition/attached_pic")
                        .and_then(Value::as_u64)
                        != Some(1)
                    && tag(&stream["pix_fmt"]).is_some()
            })
        })
}

pub(super) fn apply(
    value: &mut Inspection,
    stream: &Value,
    index: u64,
    formats: Option<&HashMap<String, PixelFormat>>,
) {
    let mut field = |origin, label, text: &str| {
        value.field("Color", origin, &format!("{index} · {label}"), text);
    };
    let pixel_format = tag(&stream["pix_fmt"]);
    if let Some(name) = pixel_format {
        field(Origin::Embedded, "Pixel format", name);
    }
    let format = pixel_format.and_then(|name| formats?.get(name));
    let raw_depth = ["bits_per_raw_sample", "bits_per_sample"]
        .into_iter()
        .find_map(|key| {
            let value = &stream[key];
            value
                .as_u64()
                .or_else(|| value.as_str()?.parse().ok())
                .filter(|bits| *bits > 0)
        });
    if let Some(bits) = raw_depth {
        field(Origin::Embedded, "Bit depth", &bits.to_string());
    }
    if let Some(format) = format {
        let depths: Vec<_> = format
            .components
            .iter()
            .map(|component| component.bit_depth)
            .collect();
        if let Some(&depth) = depths.first() {
            if depths.iter().all(|&component| component == depth) {
                if raw_depth.is_none() {
                    field(Origin::Derived, "Bit depth", &depth.to_string());
                } else if raw_depth != Some(u64::from(depth)) {
                    field(Origin::Derived, "Decoded bit depth", &depth.to_string());
                }
            } else {
                let depths = depths
                    .iter()
                    .map(u8::to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                field(Origin::Derived, "Component bit depths", &depths);
            }
        }
        let subsampling = match (format.log2_chroma_w, format.log2_chroma_h) {
            (Some(0), Some(0)) => Some("4:4:4"),
            (Some(1), Some(0)) => Some("4:2:2"),
            (Some(1), Some(1)) => Some("4:2:0"),
            (Some(0), Some(1)) => Some("4:4:0"),
            (Some(2), Some(0)) => Some("4:1:1"),
            (Some(2), Some(2)) => Some("4:1:0"),
            _ => None,
        };
        if format.flags.palette != 0 {
            field(Origin::Derived, "Color model", "Indexed color");
        } else if format.flags.rgb != 0 {
            field(Origin::Derived, "Color model", "RGB");
        } else if let Some(subsampling) = subsampling {
            field(Origin::Derived, "Color model", "YUV");
            field(Origin::Derived, "Chroma subsampling", subsampling);
        } else if format.nb_components <= 2 {
            field(Origin::Derived, "Color model", "Grayscale");
        }
        field(
            Origin::Derived,
            "Color components",
            &format.nb_components.to_string(),
        );
        if let Some(bits) = format.bits_per_pixel {
            field(Origin::Derived, "Decoded bits per pixel", &bits.to_string());
        }
        if format.flags.palette == 0 {
            field(
                Origin::Derived,
                "Alpha",
                if format.flags.alpha != 0 {
                    "Present"
                } else {
                    "Absent"
                },
            );
        }
    }
    for (key, label) in [
        ("color_space", "Matrix coefficients"),
        ("color_primaries", "Color primaries"),
        ("color_transfer", "Transfer function"),
        ("color_range", "Color range"),
        ("chroma_location", "Chroma location"),
    ] {
        if let Some(text) = tag(&stream[key]) {
            let text = match (key, text) {
                ("color_range", "tv") => "Limited (tv)",
                ("color_range", "pc") => "Full (pc)",
                _ => text,
            };
            field(Origin::Embedded, label, text);
        }
    }
    for side_data in stream["side_data_list"]
        .as_array()
        .into_iter()
        .flatten()
        .take(32)
    {
        match side_data["side_data_type"].as_str() {
            Some("Mastering display metadata") => {
                if let (Some(min), Some(max)) = (
                    tag(&side_data["min_luminance"]),
                    tag(&side_data["max_luminance"]),
                ) {
                    field(
                        Origin::Embedded,
                        "Mastering luminance (cd/m²)",
                        &format!("{min} – {max}"),
                    );
                }
                for (key, label) in [
                    ("red", "Mastering red"),
                    ("green", "Mastering green"),
                    ("blue", "Mastering blue"),
                    ("white_point", "Mastering white point"),
                ] {
                    if let (Some(x), Some(y)) = (
                        tag(&side_data[format!("{key}_x")]),
                        tag(&side_data[format!("{key}_y")]),
                    ) {
                        field(Origin::Embedded, label, &format!("{x}, {y}"));
                    }
                }
            }
            Some("Content light level metadata") => {
                for (key, label) in [
                    ("max_content", "MaxCLL (cd/m²)"),
                    ("max_average", "MaxFALL (cd/m²)"),
                ] {
                    if let Some(level) = side_data[key].as_u64().filter(|level| *level > 0) {
                        field(Origin::Embedded, label, &level.to_string());
                    }
                }
            }
            Some("DOVI configuration record") => {
                if let Some(profile) = side_data["dv_profile"].as_u64() {
                    field(
                        Origin::Embedded,
                        "Dolby Vision profile",
                        &profile.to_string(),
                    );
                }
            }
            _ => {}
        }
    }
}
