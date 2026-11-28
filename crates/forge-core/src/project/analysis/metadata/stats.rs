use super::{MetadataFile, SourceFile};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Counts = BTreeMap<String, usize>;

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectionStats {
    total_bytes: u64,
    formats: Counts,
    size_ranges: Counts,
    dimensions: Counts,
    orientations: Counts,
    cameras: Counts,
    lenses: Counts,
    focal_lengths: Counts,
    capture_months: Counts,
    profiles: Counts,
    gps_count: usize,
    gps_files: Vec<String>,
    issue_count: usize,
    missing_capture_count: usize,
    duplicate_count: usize,
    duplicates: Vec<Duplicate>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Duplicate {
    sha256: String,
    count: usize,
    names: Vec<String>,
}

impl CollectionStats {
    pub(super) fn table_fields(&self, add: &mut impl FnMut(&str, &str, String)) {
        add(
            "Collection",
            "Total size (bytes)",
            self.total_bytes.to_string(),
        );
        for (label, count) in [
            ("Files with inspection issues", self.issue_count),
            ("Images without capture date", self.missing_capture_count),
            ("Files with location", self.gps_count),
            ("Files in matching SHA-256 groups", self.duplicate_count),
        ] {
            add("Collection", label, count.to_string());
        }
        for (group, counts) in [
            ("Formats", &self.formats),
            ("File sizes", &self.size_ranges),
            ("Resolutions", &self.dimensions),
            ("Orientations", &self.orientations),
            ("Cameras", &self.cameras),
            ("Lenses", &self.lenses),
            ("Focal lengths", &self.focal_lengths),
            ("Capture months", &self.capture_months),
            ("ICC profiles", &self.profiles),
        ] {
            for (value, count) in counts {
                add(group, value, count.to_string());
            }
        }
        for name in &self.gps_files {
            add("Collection locations", "File with location", name.clone());
        }
        for duplicate in &self.duplicates {
            let value = format!("{} files\n{}", duplicate.count, duplicate.names.join("\n"));
            add("Matching files", &duplicate.sha256, value);
        }
    }

    pub(super) fn from_files(files: &[MetadataFile]) -> Self {
        let mut stats = Self::default();
        let mut hashes: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for file in files {
            let size = file.asset.bytes();
            stats.total_bytes = stats.total_bytes.saturating_add(size);
            let range = match size {
                ..=1_048_575 => "Below 1 MiB",
                1_048_576..=10_485_759 => "1–10 MiB",
                10_485_760..=104_857_599 => "10–100 MiB",
                _ => "100 MiB or larger",
            };
            increment(&mut stats.size_ranges, range);
            if let Some(hash) = match &file.asset {
                SourceFile::Managed(asset) => Some(asset.sha256.as_str()),
                SourceFile::Directory(file) => file.sha256.as_deref(),
            } {
                hashes.entry(hash).or_default().push(file.asset.name());
            }
            stats.issue_count += usize::from(file.issue.is_some());
            let Some(details) = &file.inspection else {
                continue;
            };
            increment(&mut stats.formats, &details.format);
            if let Some([width, height]) = details.dimensions {
                increment(&mut stats.dimensions, &format!("{width} × {height}"));
                let rotated = details
                    .tag("EXIF orientation")
                    .and_then(|value| value.parse::<u8>().ok())
                    .is_some_and(|n| (5..=8).contains(&n));
                let orientation = if width == height {
                    "Square"
                } else if (width > height) ^ rotated {
                    "Landscape"
                } else {
                    "Portrait"
                };
                increment(&mut stats.orientations, orientation);
            }
            for (map, label) in [
                (&mut stats.cameras, "Camera model"),
                (&mut stats.lenses, "Lens model"),
                (&mut stats.focal_lengths, "Focal length"),
                (&mut stats.profiles, "ICC profile"),
            ] {
                if let Some(tag) = details.tag(label) {
                    increment(map, tag);
                }
            }
            if let Some(month) = details.tag("Capture date").and_then(capture_month) {
                increment(&mut stats.capture_months, &month);
            } else if details.mime.starts_with("image/") {
                stats.missing_capture_count += 1;
            }
            if details.location {
                stats.gps_count += 1;
                if stats.gps_files.len() < 100 {
                    stats.gps_files.push(file.asset.name().into());
                }
            }
        }
        for (hash, names) in hashes.into_iter().filter(|(_, names)| names.len() > 1) {
            stats.duplicate_count += names.len();
            if stats.duplicates.len() < 64 {
                stats.duplicates.push(Duplicate {
                    sha256: hash.to_owned(),
                    count: names.len(),
                    names: names.into_iter().take(24).map(str::to_owned).collect(),
                });
            }
        }
        stats
    }
}

fn increment(map: &mut Counts, value: &str) {
    let key: String = value.chars().take(128).collect();
    if let Some(count) = map.get_mut(&key) {
        *count += 1;
    } else if map.len() < 256 {
        map.insert(key, 1);
    }
}

fn capture_month(value: &str) -> Option<String> {
    let prefix = value.get(..7)?.as_bytes();
    if prefix[..4].iter().all(u8::is_ascii_digit)
        && matches!(prefix[4], b':' | b'-')
        && prefix[5..].iter().all(u8::is_ascii_digit)
    {
        Some(format!("{}-{}", &value[..4], &value[5..7]))
    } else {
        None
    }
}
