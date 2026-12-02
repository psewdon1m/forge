mod camera;
mod containers;
mod images;
mod media;
mod models;

use std::{
    collections::{BTreeMap, HashSet},
    fs::{File as NativeFile, OpenOptions},
    io::Seek,
};

use super::*;
use crate::{
    assets::{MAX_BATCH_BYTES, MAX_FILE_BYTES},
    data_links::DataType,
    workflow::METADATA_CLEANER,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerSummary {
    pub id: Uuid,
    pub total: usize,
    pub cleaned: usize,
    pub failed: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanerStatus {
    pub total: usize,
    pub last: Option<CleanerSummary>,
}

struct CleanedFile {
    asset: AssetRef,
    handle: NativeFile,
}

struct Entry {
    name: String,
    format: String,
    state: &'static str,
    detail: String,
    removed: BTreeMap<String, u32>,
}

pub(super) struct Batch {
    files: Vec<CleanedFile>,
    report: Vec<Entry>,
    summary: CleanerSummary,
}

type Removed = BTreeMap<String, u32>;
type Cleaned = (Vec<u8>, Removed);

fn note(removed: &mut Removed, item: impl Into<String>) {
    let item = item.into();
    if removed.len() < 32 || removed.contains_key(&item) {
        *removed.entry(item).or_default() += 1;
    } else {
        *removed.entry("Other metadata entries".into()).or_default() += 1;
    }
}

fn malformed() -> Error {
    Error::Invalid("The file structure could not be cleaned safely")
}
fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FORMAT_UNAVAILABLE",
        "No verified cleaning adapter is available for this format",
    )
}

impl Project {
    fn cleaner_input(&self, space: &Space, target: Uuid) -> Result<(Vec<SourceFile>, usize)> {
        if !space.nodes.iter().any(|node| node.id == target &&
            matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. } if type_id == METADATA_CLEANER)) {
            return Err(Error::Invalid("Choose a Metadata Cleaner object"));
        }
        let mut known = HashSet::new();
        let mut result = Vec::new();
        let mut unavailable = 0;
        for input in space.links.iter().filter(|link| {
            link.target.node_id == target
                && link.target.port_id == "files"
                && matches!(
                    link.data_type,
                    DataType::FileCollection | DataType::ImageCollection
                )
        }) {
            let (source, link) = linked_source(space, target, input.id)?;
            let collection = LinkedCollection::from_link(self, space, source, link)?;
            unavailable += collection.unavailable_count();
            for file in collection.files(&self.connection, 0..collection.len())? {
                if known.insert(file.version_id()) {
                    if result.len() == 5000 {
                        return Err(Error::Limit);
                    }
                    result.push(file);
                }
            }
        }
        Ok((result, unavailable))
    }

    pub fn metadata_cleaner_status(&self, target: Uuid) -> Result<CleanerStatus> {
        let (space, _, _) = self.read_data_head()?;
        let (files, unavailable) = self.cleaner_input(&space, target)?;
        Ok(CleanerStatus {
            total: files.len() + unavailable,
            last: self
                .cleaner_outputs
                .get(&target)
                .map(|batch| batch.summary.clone()),
        })
    }

    pub fn run_metadata_cleaner(
        &mut self,
        target: Uuid,
        run: Uuid,
        mut observe: impl FnMut(u64, u64) -> Result<()>,
    ) -> Result<CleanerSummary> {
        let (space, _, _) = self.read_data_head()?;
        let (inputs, unavailable) = self.cleaner_input(&space, target)?;
        let total = inputs.len() + unavailable;
        if total == 0 {
            self.cleaner_outputs.remove(&target);
            return Err(Error::Link(
                "WORKFLOW_INPUT_MISSING",
                "Connect a file or file collection first",
            ));
        }
        let mut batch = Batch {
            files: Vec::new(),
            report: Vec::new(),
            summary: CleanerSummary {
                id: run,
                total,
                cleaned: 0,
                failed: 0,
            },
        };
        let total_units = total as u64 * 100;
        let mut budget = MAX_BATCH_BYTES;
        observe(0, total_units)?;
        for (index, source) in inputs.iter().enumerate() {
            let mut input = source.clone();
            let start = index as u64 * 100;
            let filename = match &input {
                SourceFile::Directory(file) => file
                    .relative_path
                    .last()
                    .map_or(input.name(), String::as_str),
                SourceFile::Managed(_) => input.name(),
            }
            .to_owned();
            let mut entry = Entry {
                name: filename.clone(),
                format: input
                    .format()
                    .map(|format| format.suffix().into())
                    .unwrap_or_default(),
                state: "Cleaned",
                detail: String::new(),
                removed: BTreeMap::new(),
            };
            let result = (|| -> Result<CleanedFile> {
                let format = input.format().ok_or_else(unsupported)?;
                if input.bytes() > MAX_FILE_BYTES || input.bytes() > budget {
                    return Err(Error::Limit);
                }
                let expected = match &input {
                    SourceFile::Directory(file) => file.sha256.clone(),
                    _ => None,
                };
                let mut bytes = Vec::new();
                input.verify(self, &mut bytes, MAX_FILE_BYTES, || {
                    observe(start, total_units)
                })?;
                if expected.is_some_and(|hash| digest(&bytes) != hash) {
                    return Err(Error::AssetIntegrity);
                }
                budget -= bytes.len() as u64;
                observe(start + 25, total_units)?;
                let (cleaned, removed) = clean(format, &filename, bytes)?;
                observe(start + 85, total_units)?;
                if cleaned.len() as u64 > MAX_FILE_BYTES {
                    return Err(Error::Limit);
                }
                let asset = AssetRef {
                    asset_id: Uuid::new_v4(),
                    version_id: Uuid::new_v4(),
                    name: filename.clone(),
                    format,
                    bytes: cleaned.len() as u64,
                    sha256: digest(&cleaned),
                };
                let mut handle = ephemeral()?;
                handle.write_all(&cleaned)?;
                handle.rewind()?;
                entry.state = if removed.is_empty() {
                    "No removable metadata"
                } else {
                    "Cleaned"
                };
                entry.removed = removed;
                entry.detail = match format {
                    AssetFormat::Raw => "Sensor calibration, camera identity, and proprietary MakerNotes are retained.",
                    AssetFormat::Tiff | AssetFormat::Heic => "Image layout, orientation and color information are retained.",
                    AssetFormat::Psd => "Document image resources were checked. Layer and smart-object data are retained.",
                    AssetFormat::Gltf | AssetFormat::Glb => "Scene data and resource references are retained. Embedded binary resources are kept intact.",
                    AssetFormat::Fbx => "Scene connections, objects and animation are retained.",
                    AssetFormat::Usd => "Scene composition and resource references are retained.",
                    AssetFormat::Abc => "Archive-level metadata was checked. Schema, object metadata and samples are retained.",
                    _ => "",
                }.into();
                Ok(CleanedFile { asset, handle })
            })();
            match result {
                Ok(file) => {
                    batch.files.push(file);
                    batch.summary.cleaned += 1;
                }
                Err(error) => {
                    entry.state = match error {
                        Error::Limit => "Limit",
                        Error::Link("CLEAN_FORMAT_UNAVAILABLE", _) => "Unsupported",
                        _ => "Failed",
                    };
                    entry.detail = error.to_string();
                    batch.summary.failed += 1;
                }
            }
            batch.report.push(entry);
            observe(start + 100, total_units)?;
        }
        if unavailable > 0 {
            batch.report.push(Entry {
                name: String::new(),
                format: String::new(),
                state: "Unavailable",
                detail: format!("{unavailable} source files could not be read"),
                removed: BTreeMap::new(),
            });
            batch.summary.failed += unavailable;
        }
        let (current, _, _) = self.read_data_head()?;
        let (files, absent) = self.cleaner_input(&current, target)?;
        if absent != unavailable
            || files.len() != inputs.len()
            || files.iter().zip(&inputs).any(|(a, b)| !a.same_version(b))
        {
            return Err(Error::Link(
                "SOURCE_CHANGED",
                "The connected files changed during cleaning",
            ));
        }
        observe(total_units, total_units)?;
        let summary = batch.summary.clone();
        self.cleaner_outputs.retain(|id, _| {
            current.nodes.iter().any(|node| node.id == *id &&
            matches!(&node.content, Content::Portal { type_id, .. } if type_id == METADATA_CLEANER))
        });
        self.cleaner_outputs.insert(target, batch);
        Ok(summary)
    }

    pub(super) fn cleaner_assets(&self, target: Uuid) -> Vec<AssetRef> {
        self.cleaner_outputs
            .get(&target)
            .map_or_else(Vec::new, |batch| {
                batch.files.iter().map(|file| file.asset.clone()).collect()
            })
    }

    pub(super) fn is_cleaner_asset(&self, asset: &AssetRef) -> bool {
        self.cleaner_outputs
            .values()
            .any(|batch| batch.files.iter().any(|file| &file.asset == asset))
    }

    pub(super) fn open_cleaner_asset(&self, asset: &AssetRef) -> Result<Option<NativeFile>> {
        let Some(record) = self
            .cleaner_outputs
            .values()
            .flat_map(|batch| &batch.files)
            .find(|file| &file.asset == asset)
        else {
            return Ok(None);
        };
        let mut handle = record.handle.try_clone()?;
        handle.rewind()?;
        Ok(Some(handle))
    }

    pub(super) fn cleaner_table(&self, target: Uuid) -> Vec<[String; 5]> {
        let mut rows = Vec::new();
        if let Some(batch) = self.cleaner_outputs.get(&target) {
            for (index, item) in batch.report.iter().enumerate() {
                let number = (index + 1).to_string();
                let mut add = |group: &str, field: &str, value: &str| {
                    rows.push([
                        number.clone(),
                        group.into(),
                        field.into(),
                        value.into(),
                        "Metadata Cleaner".into(),
                    ]);
                };
                add("File", "Name", &item.name);
                add("File", "Format", &item.format);
                add("File", "Status", item.state);
                if !item.detail.is_empty() {
                    add("File", "Detail", &item.detail);
                }
                for (field, occurrences) in &item.removed {
                    add("Removed", field, &occurrences.to_string());
                }
            }
        }
        rows
    }
}

fn ephemeral() -> Result<NativeFile> {
    let path = std::env::temp_dir().join(format!("forge-cleaned-{}", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_TEMPORARY, FILE_FLAG_DELETE_ON_CLOSE,
        };
        options
            .attributes(FILE_ATTRIBUTE_TEMPORARY)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE);
    }
    let file = options.open(&path)?;
    #[cfg(not(windows))]
    std::fs::remove_file(&path)?;
    Ok(file)
}

fn clean(format: AssetFormat, name: &str, bytes: Vec<u8>) -> Result<Cleaned> {
    use AssetFormat::*;
    match format {
        Jpeg => images::jpeg(&bytes),
        Png => images::png(&bytes),
        Webp => images::webp(&bytes),
        Gif => images::gif(&bytes),
        Tiff | Raw | Heic => camera::clean(format, name, bytes),
        Psd => camera::psd(&bytes),
        Wav => media::wav(&bytes),
        Flac => media::flac(&bytes),
        Mp3 | Aac | M4a | Mp4 | Mov | Mkv | Webm => media::remux(format, name, bytes),
        Pdf => containers::pdf(&bytes),
        Zip | Docx | Xlsx | Pptx | Odt => containers::zip(format, &bytes),
        Svg | Svgz => containers::svg(format, &bytes),
        Obj | Fbx | Gltf | Glb | Usd | Abc | Step => models::clean(format, name, bytes),
        Md => markdown(bytes),
        Txt | Csv | Tsv | Json => {
            if bytes.contains(&0)
                && !(bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]))
            {
                return Err(malformed());
            }
            Ok((bytes, Removed::new()))
        }
        _ => Err(unsupported()),
    }
}

fn markdown(mut bytes: Vec<u8>) -> Result<Cleaned> {
    if bytes.contains(&0) {
        return Err(unsupported());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| unsupported())?;
    let start = if text.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    let mut lines = text[start..].split_inclusive('\n');
    let first = lines.next().unwrap_or_default();
    let marker = first.trim_end_matches(['\r', '\n']);
    let mut removed = Removed::new();
    if !matches!(marker, "---" | "+++") {
        return Ok((bytes, removed));
    }
    let mut end = start + first.len();
    let mut properties = false;
    for line in lines {
        end += line.len();
        let line = line.trim_end_matches(['\r', '\n']);
        if line == marker || marker == "---" && line == "..." {
            if properties {
                bytes.drain(start..end);
                note(&mut removed, "Markdown front matter");
            }
            break;
        }
        if !line.is_empty() && !line.starts_with(char::is_whitespace) {
            properties |= line
                .split_once(if marker == "---" { ':' } else { '=' })
                .is_some_and(|(key, _)| {
                    !key.trim().is_empty()
                        && key
                            .chars()
                            .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_' | ' '))
                });
        }
    }
    Ok((bytes, removed))
}
