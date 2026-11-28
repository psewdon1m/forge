#[cfg(windows)]
use std::collections::HashMap;
use std::{io::Write, path::Path};

use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{AssetFormat, Content, Error, Result};

pub const DIRECTORY_TYPE: &str = "forge.directory";
const MAX_COLLECTION_ENTRIES: usize = 5_000;

const MAX_COMPONENT: usize = 240;
const MAX_DEPTH: usize = 32;

fn reserved_root(value: &str) -> bool {
    [".forge", "assets", ".archive"]
        .iter()
        .any(|name| value.eq_ignore_ascii_case(name))
}

pub(crate) fn component(value: &str, at_root: bool) -> Result<()> {
    let base = value
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let reserved = matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        base.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if value.trim().is_empty()
        || value.encode_utf16().count() > MAX_COMPONENT
        || value.ends_with(['.', ' '])
        || value.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
        || value.chars().any(char::is_control)
        || reserved
        || at_root && reserved_root(value)
    {
        return Err(Error::Invalid(
            "This name is outside the writable project tree",
        ));
    }
    Ok(())
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Directory {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluded_folders: Vec<Vec<String>>,
}

impl Directory {
    pub fn decode(payload: &str) -> Result<Self> {
        let directory: Self = serde_json::from_str(payload)
            .map_err(|_| Error::Invalid("Invalid Directory payload"))?;
        directory.validate()?;
        Ok(directory)
    }

    pub fn from_content(content: &Content) -> Result<Self> {
        match content {
            Content::Portal {
                type_id,
                schema_version: 1,
                payload,
                ..
            } if type_id == DIRECTORY_TYPE => Self::decode(payload),
            _ => Err(Error::Invalid("Open a Directory card in this project")),
        }
    }

    fn validate(&self) -> Result<()> {
        for path in std::iter::once(&self.folder).chain(&self.excluded_folders) {
            validate_folder(path)?;
        }
        Ok(())
    }

    pub fn set_excluded(&mut self, folder: Vec<String>, excluded: bool) -> Result<()> {
        validate_folder(&folder)?;
        let key = folder
            .iter()
            .map(|name| folder_key(name))
            .collect::<Vec<_>>();
        self.excluded_folders.retain(|path| {
            !path
                .iter()
                .map(|name| folder_key(name))
                .eq(key.iter().cloned())
        });
        if excluded {
            self.excluded_folders.push(folder);
        }
        Ok(())
    }

    pub fn store(&self, content: &mut Content) -> Result<()> {
        match content {
            Content::Portal {
                type_id,
                schema_version: 1,
                payload,
                ..
            } if type_id == DIRECTORY_TYPE => {
                self.validate()?;
                *payload = serde_json::to_string(self)?;
                Ok(())
            }
            _ => Err(Error::Invalid("Open a Directory card in this project")),
        }
    }
}

fn validate_folder(path: &[String]) -> Result<()> {
    if path.len() > MAX_DEPTH {
        return Err(Error::Invalid(
            "Directory nesting exceeds the supported depth",
        ));
    }
    for (depth, name) in path.iter().enumerate() {
        component(name, depth == 0)?;
    }
    Ok(())
}

fn folder_key(name: &str) -> String {
    name.chars()
        .map(|character| {
            let mut upper = character.to_uppercase();
            let first = upper.next().unwrap_or(character);
            if upper.next().is_none() {
                first
            } else {
                character
            }
        })
        .collect()
}

#[cfg(windows)]
#[derive(Default)]
struct Exclusions {
    excluded: bool,
    children: HashMap<String, Self>,
}

#[cfg(windows)]
impl Exclusions {
    fn new(paths: &[Vec<String>]) -> Self {
        let mut root = Self::default();
        for path in paths {
            let mut current = &mut root;
            for name in path {
                current = current.children.entry(folder_key(name)).or_default();
            }
            current.excluded = true;
        }
        root
    }

    fn child(&self, name: &str) -> Option<&Self> {
        if self.children.is_empty() {
            return None;
        }
        self.children.get(&folder_key(name))
    }

    fn at(&self, path: &[String]) -> Option<&Self> {
        let mut current = self;
        for name in path {
            if current.excluded {
                break;
            }
            current = current.child(name)?;
        }
        Some(current)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectoryFile {
    pub asset_id: Uuid,
    pub version_id: Uuid,
    pub name: String,
    pub relative_path: Vec<String>,
    pub fingerprint: String,
    pub bytes: u64,
    pub format: Option<AssetFormat>,
    pub sha256: Option<String>,
}

pub(crate) struct FileCollection {
    pub revision: String,
    pub files: Vec<DirectoryFile>,
    pub unavailable_count: usize,
}

pub(crate) fn file_collection(root: &Dir, directory: &Directory) -> Result<FileCollection> {
    let folder = &directory.folder;
    let mut files = Vec::new();
    let mut unavailable = Vec::new();
    let mut visited = 0;
    walk(root, directory, VersionBasis::Metadata, |folder, entry| {
        visited += 1;
        if visited > MAX_COLLECTION_ENTRIES {
            return Err(Error::Invalid(
                "Directory source supports up to 5000 entries",
            ));
        }
        if entry.kind == EntryKind::Folder && folder.len() < MAX_DEPTH {
            return Ok(());
        }
        let mut path = folder.to_vec();
        path.push(entry.name);
        match (entry.kind, entry.bytes, entry.version) {
            (EntryKind::File, Some(bytes), Some(fingerprint)) => {
                let mut identity = Sha256::new();
                identity.update(b"forge.directory.file.v1");
                hash_path(&mut identity, &path);
                let asset_id = hashed_id(identity);
                let mut version = Sha256::new();
                version.update(b"forge.directory.version.v1");
                version.update(asset_id.as_bytes());
                version.update(fingerprint.as_bytes());
                let format =
                    AssetFormat::from_path(Path::new(path.last().expect("file path"))).ok();
                files.push(DirectoryFile {
                    asset_id,
                    version_id: hashed_id(version),
                    name: path.join("/"),
                    relative_path: path,
                    bytes,
                    fingerprint,
                    format,
                    sha256: None,
                });
            }
            _ => unavailable.push(path),
        }
        Ok(())
    })?;
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    unavailable.sort();
    let mut revision = Sha256::new();
    revision.update(b"forge.directory.collection.v1");
    if !folder.is_empty() {
        hash_path(&mut revision, folder);
    }
    revision.update((files.len() as u64).to_le_bytes());
    for item in &files {
        revision.update(item.version_id.as_bytes());
    }
    for path in &unavailable {
        hash_path(&mut revision, path);
    }
    Ok(FileCollection {
        files,
        unavailable_count: unavailable.len(),
        revision: format!("{:x}", revision.finalize()),
    })
}

pub(crate) fn statistics(root: &Dir, directory: &Directory) -> Result<(u64, u64)> {
    let (mut count, mut bytes) = (0u64, 0u64);
    walk(root, directory, VersionBasis::Statistics, |_, entry| {
        if let Some(size) = entry.bytes {
            count += 1;
            bytes = bytes.checked_add(size).ok_or(Error::Limit)?;
        }
        Ok(())
    })?;
    Ok((count, bytes))
}

fn walk(
    root: &Dir,
    directory: &Directory,
    basis: VersionBasis,
    mut visit: impl FnMut(&[String], DirectoryEntry) -> Result<()>,
) -> Result<()> {
    #[cfg(windows)]
    {
        windows::walk(root, directory, basis, &mut visit)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, directory, basis, &mut visit);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

pub(crate) fn canonical_folder(root: &Dir, folder: &[String]) -> Result<Vec<String>> {
    #[cfg(windows)]
    {
        windows::canonical_folder(root, folder)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, folder);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

fn hash_path(hasher: &mut Sha256, path: &[String]) {
    hasher.update((path.len() as u64).to_le_bytes());
    for name in path {
        hasher.update((name.len() as u64).to_le_bytes());
        hasher.update(name.as_bytes());
    }
}

fn hashed_id(hasher: Sha256) -> Uuid {
    let digest = hasher.finalize();
    uuid::Builder::from_custom_bytes(digest[..16].try_into().expect("SHA-256 covers UUID"))
        .into_uuid()
}

pub(crate) fn inspection_file(root: &Dir, file: &DirectoryFile) -> Result<std::fs::File> {
    #[cfg(windows)]
    {
        Ok(windows::inspection_file(root, file)?.into_std())
    }
    #[cfg(not(windows))]
    {
        let _ = (root, file);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

pub(crate) fn read_file(
    root: &Dir,
    file: &DirectoryFile,
    limit: u64,
    output: &mut impl Write,
    checkpoint: impl FnMut() -> Result<()>,
) -> Result<String> {
    #[cfg(windows)]
    {
        windows::read_file(root, file, limit, output, checkpoint)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, file, limit, output, checkpoint);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    pub folder_version: String,
    pub entries: Vec<DirectoryEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub name: String,
    pub kind: EntryKind,
    pub bytes: Option<u64>,
    pub version: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Folder,
    Unavailable,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectorySelection {
    pub parent: Vec<String>,
    pub name: String,
    pub version: String,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DirectoryChange {
    CreateFolder {
        parent: Vec<String>,
        folder_version: String,
        name: String,
    },
    CreateFile {
        parent: Vec<String>,
        folder_version: String,
        name: String,
    },
    Rename {
        parent: Vec<String>,
        name: String,
        version: String,
        new_name: String,
    },
    Move {
        parent: Vec<String>,
        name: String,
        version: String,
        destination: Vec<String>,
        destination_version: String,
    },
    Copy {
        entry: DirectorySelection,
        destination: Vec<String>,
        destination_version: String,
        new_name: String,
    },
    Delete {
        parent: Vec<String>,
        name: String,
        version: String,
    },
}

pub(crate) fn read_media(
    root: &Dir,
    entry: &DirectorySelection,
    limit: u64,
    output: &mut impl Write,
) -> Result<()> {
    #[cfg(windows)]
    {
        windows::read_media(root, entry, limit, output)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, entry, limit, output);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

#[cfg(windows)]
mod windows;

#[cfg(windows)]
pub(crate) fn fingerprint_regular(file: &cap_std::fs::File) -> Result<(u64, String)> {
    windows::fingerprint_regular(file, false)
}

#[cfg(windows)]
pub(crate) fn fingerprint_archive_member(file: &cap_std::fs::File) -> Result<(u64, String)> {
    windows::fingerprint_regular(file, true)
}

#[derive(Clone, Copy)]
enum VersionBasis {
    Metadata,
    #[cfg(windows)]
    Mutation,
    #[cfg(windows)]
    Browse,
    Statistics,
}

pub(crate) fn list(root: &Dir, folder: &[String], metadata_only: bool) -> Result<DirectoryListing> {
    #[cfg(windows)]
    {
        let basis = if metadata_only {
            VersionBasis::Browse
        } else {
            VersionBasis::Mutation
        };
        windows::list(root, folder, basis)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, folder, metadata_only);
        Err(crate::Error::Invalid("Project Directory requires Windows"))
    }
}

pub(crate) fn selection_version(root: &Dir, entry: &DirectorySelection) -> Result<String> {
    #[cfg(windows)]
    {
        windows::selection_version(root, entry)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, entry);
        Err(Error::Invalid("Project Directory requires Windows"))
    }
}

pub(crate) fn change(root: &Dir, action: DirectoryChange) -> Result<()> {
    #[cfg(windows)]
    {
        windows::change(root, action)
    }
    #[cfg(not(windows))]
    {
        let _ = (root, action);
        Err(crate::Error::Invalid("Project Directory requires Windows"))
    }
}
