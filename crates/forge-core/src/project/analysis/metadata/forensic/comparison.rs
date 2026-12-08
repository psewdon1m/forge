use super::*;

const MAX_PEERS: usize = 24;
const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const MAX_HISTORY: usize = 32;

pub(super) fn check_extension(report: &mut ForensicReport, name: &str, kind: Option<Kind>) {
    let extension = std::path::Path::new(name)
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let expected = match extension.as_str() {
        "jpg" | "jpeg" => Kind::Jpeg,
        "png" => Kind::Png,
        "pdf" => Kind::Pdf,
        "zip" | "usdz" | "docx" | "pptx" | "xlsx" | "odt" => Kind::Zip,
        "exe" | "dll" => Kind::Pe,
        _ => return,
    };
    if let Some(actual) = kind.filter(|&kind| kind != expected) {
        report.finding("signatureMismatch", "File extension conflicts with its binary signature", Confidence::Observed,
            "Binary signature and file extension", json!({"extension": extension, "expected": expected.label(), "observed": actual.label()}));
    }
}

pub(super) fn metadata_conflicts(
    report: &mut ForensicReport,
    file: &MetadataFile,
    tags: Option<&Json>,
    status: deep::Status,
) {
    let Some(tags) = tags.and_then(Json::as_object) else {
        let reason = status.reason();
        let status = match status {
            deep::Status::NotApplicable => "unsupported",
            deep::Status::Unavailable => "unavailable",
            deep::Status::InputLimit | deep::Status::OutputLimit | deep::Status::TimedOut => {
                "limit"
            }
            _ => "partial",
        };
        report.check_with_reason(
            "Metadata conflicts",
            status,
            "The embedded tag extractor returned no usable fields.",
            reason,
        );
        return;
    };
    report.check(
        "Metadata conflicts",
        "complete",
        "Compared supported EXIF and XMP assertions about the same property.",
    );
    for (title, left, right, date) in [
        (
            "Recorded authorship differs",
            &["IFD0:Artist"][..],
            &["XMP-dc:Creator"][..],
            false,
        ),
        (
            "Recorded camera make differs",
            &["IFD0:Make"],
            &["XMP-tiff:Make"],
            false,
        ),
        (
            "Recorded camera model differs",
            &["IFD0:Model"],
            &["XMP-tiff:Model"],
            false,
        ),
        (
            "Recorded capture time differs",
            &["ExifIFD:DateTimeOriginal"],
            &["XMP-exif:DateTimeOriginal"],
            true,
        ),
    ] {
        let readings = |keys: &[&str]| -> Vec<(String, String)> {
            let mut values: Vec<_> = tags
                .iter()
                .filter_map(|(key, value)| {
                    let (group, tag) = key.split_once(':')?;
                    let tag = tag.rsplit(':').next()?;
                    if !keys
                        .iter()
                        .any(|candidate| candidate.split_once(':') == Some((group, tag)))
                    {
                        return None;
                    }
                    let value = value
                        .as_str()
                        .or_else(|| {
                            let list = value.as_array()?;
                            (list.len() == 1).then(|| list[0].as_str()).flatten()
                        })?
                        .trim();
                    if value.is_empty()
                        || value.len() > 256
                        || value.contains(['/', '\\', '@'])
                        || value.contains("://")
                    {
                        return None;
                    }
                    Some((key.clone(), value.to_owned()))
                })
                .take(8)
                .collect();
            values.sort_unstable();
            values
        };
        let a = readings(left);
        let b = readings(right);
        if a.len() != 1 || b.len() != 1 {
            continue;
        }
        let (a_key, a_value) = &a[0];
        let (b_key, b_value) = &b[0];
        let differs = if date {
            dates_differ(a_value, b_value)
        } else {
            !a_value.eq_ignore_ascii_case(b_value)
        };
        if differs {
            report.finding("metadataConflict", title, Confidence::Recorded, "ExifTool group-qualified tags", json!({
                "readings": [{"key": a_key, "value": a_value}, {"key": b_key, "value": b_value}],
            }));
        }
    }
    if let Some(image) = file.image.as_ref() {
        for (tag, measured) in [
            ("ExifImageWidth", image.width),
            ("ExifImageHeight", image.height),
        ] {
            for (key, value) in tags
                .iter()
                .filter(|(key, _)| {
                    key.starts_with("ExifIFD:") && key.rsplit(':').next() == Some(tag)
                })
                .take(4)
            {
                if let Some(number) = value
                    .as_u64()
                    .filter(|&number| number > 0 && number != u64::from(measured))
                {
                    report.finding(
                        "recordedDimensionsDiffer",
                        "Recorded dimension differs from image structure",
                        Confidence::Observed,
                        "Image header and EXIF",
                        json!({"key": key, "recorded": number, "measured": measured}),
                    );
                }
            }
        }
    }
}

fn dates_differ(a: &str, b: &str) -> bool {
    fn split(value: &str) -> Option<(String, &str)> {
        let prefix = value.get(..19)?;
        if !prefix.bytes().enumerate().all(|(index, byte)| match index {
            4 | 7 => matches!(byte, b':' | b'-'),
            10 => matches!(byte, b' ' | b'T'),
            13 | 16 => byte == b':',
            _ => byte.is_ascii_digit(),
        }) {
            return None;
        }
        Some((
            prefix.chars().filter(char::is_ascii_digit).collect(),
            &value[19..],
        ))
    }
    match (split(a), split(b)) {
        (Some((a, a_suffix)), Some((b, b_suffix))) => a_suffix == b_suffix && a != b,
        _ => false,
    }
}

pub(super) fn hash(file: &SourceFile) -> Option<&str> {
    match file {
        SourceFile::Managed(asset) => Some(&asset.sha256),
        SourceFile::Directory(file) => file.sha256.as_deref(),
    }
}

fn image_dimensions(file: &MetadataFile) -> Option<(u32, u32)> {
    let image = file.image.as_ref()?;
    (file.asset.bytes() <= MAX_IMAGE_BYTES
        && u64::from(image.width) * u64::from(image.height) <= MAX_PIXELS)
        .then_some((image.width, image.height))
}

fn supported_raster(bytes: &[u8]) -> Option<AssetFormat> {
    match boundaries::kind(bytes) {
        Some(Kind::Jpeg) => Some(AssetFormat::Jpeg),
        Some(Kind::Png) => Some(AssetFormat::Png),
        _ if bytes.get(..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => {
            Some(AssetFormat::Webp)
        }
        _ => None,
    }
}

struct Fingerprint {
    bits: u64,
    average: [u32; 3],
}

fn image_fingerprint(bytes: &[u8]) -> Option<Fingerprint> {
    let format = supported_raster(bytes)?;
    let reader = image_reader(Cursor::new(bytes), format).ok()?;
    let (width, height) = image_reader(Cursor::new(bytes), format)
        .ok()?
        .into_dimensions()
        .ok()?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let rendered = reader
        .decode()
        .ok()?
        .resize_exact(9, 8, image::imageops::FilterType::Triangle)
        .to_rgba8();
    let mut average = [0; 3];
    let mut values = [0_u32; 72];
    for (index, pixel) in rendered.pixels().enumerate() {
        let rgb = rgb_over_white(*pixel);
        for (index, component) in rgb.into_iter().enumerate() {
            average[index] += component;
        }
        values[index] = (3 * rgb[0] + 6 * rgb[1] + rgb[2]) / 10;
    }
    if values.iter().max()? - values.iter().min()? < 16 {
        return None;
    }
    let mut bits = 0_u64;
    for row in values.chunks_exact(9) {
        for pair in row.windows(2) {
            bits = (bits << 1) | u64::from(pair[0] > pair[1]);
        }
    }
    Some(Fingerprint {
        bits,
        average: average.map(|value| value / 72),
    })
}

pub(super) fn rgb_over_white(pixel: image::Rgba<u8>) -> [u32; 3] {
    let alpha = u32::from(pixel[3]);
    [pixel[0], pixel[1], pixel[2]]
        .map(|component| (u32::from(component) * alpha + 255 * (255 - alpha)) / 255)
}

pub(super) fn correlate(
    project: &Project,
    file: &MetadataFile,
    bytes: &[u8],
    peers: &[MetadataFile],
    report: &mut ForensicReport,
) -> Result<()> {
    let Some(selected_hash) = report.file_sha256.clone() else {
        return Ok(());
    };
    let selected = file.asset.version_id();
    let mut exact_count = 0;
    for peer in peers.iter().filter(|peer| {
        peer.asset.version_id() != selected && hash(&peer.asset) == Some(selected_hash.as_str())
    }) {
        exact_count += 1;
        if exact_count <= MAX_PEERS {
            report.finding("exactDuplicate", "Matching SHA‑256 in the Metadata result", Confidence::Computed, "Saved Metadata result hashes",
                json!({"versionId": peer.asset.version_id(), "name": peer.asset.name(), "sha256": selected_hash}));
        }
    }
    report.check(
        "Exact duplicates",
        if exact_count > MAX_PEERS {
            "limit"
        } else {
            "complete"
        },
        "Compared available stored SHA‑256 values in the current Metadata result.",
    );
    let SourceFile::Managed(asset) = &file.asset else {
        report.check(
            "Forge versions",
            "unsupported",
            "Directory sources have no managed version lineage.",
        );
        return similar(project, file, bytes, peers, report);
    };
    let mut query = project.connection.prepare(
        "SELECT metadata FROM asset_versions WHERE json_extract(metadata, '$.assetId')=?1 ORDER BY rowid DESC LIMIT ?2",
    )?;
    let rows = query.query_map(
        params![asset.asset_id.to_string(), (MAX_HISTORY + 1) as i64],
        |row| row.get::<_, String>(0),
    )?;
    let mut versions = Vec::new();
    for row in rows {
        let item: AssetRef = serde_json::from_str(&row?)?;
        versions.push(json!({"versionId": item.version_id, "sha256": item.sha256, "bytes": item.bytes, "selected": item.version_id == selected}));
    }
    let limited = versions.len() > MAX_HISTORY;
    versions.truncate(MAX_HISTORY);
    if !versions.is_empty() {
        report.finding(
            "forgeVersions",
            "Managed versions in the Forge asset catalog",
            Confidence::Recorded,
            "Forge asset_versions",
            json!({"versions": versions}),
        );
    }
    report.check(
        "Forge versions",
        if limited {
            "limit"
        } else if versions.is_empty() {
            "unavailable"
        } else {
            "complete"
        },
        "Read up to 32 versions of the selected asset ID from the active project.",
    );
    similar(project, file, bytes, peers, report)
}

fn similar(
    project: &Project,
    file: &MetadataFile,
    bytes: &[u8],
    peers: &[MetadataFile],
    report: &mut ForensicReport,
) -> Result<()> {
    let Some((width, height)) = image_dimensions(file) else {
        report.check(
            "Visual similarity",
            "unsupported",
            "Similarity requires a supported raster within the image budget.",
        );
        return Ok(());
    };
    let Some(left) = image_fingerprint(bytes) else {
        report.check(
            "Visual similarity",
            "unsupported",
            "No sufficiently distinct fingerprint could be computed for this raster.",
        );
        return Ok(());
    };
    let start = Instant::now();
    let mut assumed = 0;
    let mut unreadable = false;
    let selected = file.asset.version_id();
    let selected_hash = report.file_sha256.clone();
    for peer in peers {
        if peer.asset.version_id() == selected
            || (hash(&peer.asset).is_some() && hash(&peer.asset) == selected_hash.as_deref())
        {
            continue;
        }
        let Some((other_width, other_height)) = image_dimensions(peer) else {
            continue;
        };
        let a = u64::from(width) * u64::from(other_height);
        let b = u64::from(other_width) * u64::from(height);
        if a.abs_diff(b) * 100 > a.max(b) * 5 {
            continue;
        }
        assumed += 1;
        if assumed > MAX_PEERS || start.elapsed() >= Duration::from_secs(3) {
            break;
        }
        let mut candidate = peer.asset.clone();
        let Ok((candidate_bytes, _)) = deep::verified_bytes(project, &mut candidate) else {
            unreadable = true;
            continue;
        };
        let Some(right) = image_fingerprint(&candidate_bytes) else {
            continue;
        };
        let distance = (left.bits ^ right.bits).count_ones();
        let color_distance = left
            .average
            .into_iter()
            .zip(right.average)
            .map(|(a, b)| a.abs_diff(b))
            .max()
            .unwrap_or(0);
        if distance <= 6 && color_distance <= 24 {
            report.finding("visuallySimilar", "Possible visual duplicate", Confidence::Hypothesis, "64-bit difference hash and average color",
                json!({"versionId": candidate.version_id(), "name": candidate.name(), "hammingDistance": distance, "dimensions": [other_width, other_height]}));
        }
    }
    report.check(
        "Visual similarity",
        if assumed > MAX_PEERS || start.elapsed() >= Duration::from_secs(3) {
            "limit"
        } else if unreadable {
            "partial"
        } else {
            "complete"
        },
        "Compared up to 24 PNG, JPEG or WebP candidates of similar aspect ratio from this result.",
    );
    Ok(())
}
