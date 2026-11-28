use std::{
    ffi::OsStr,
    io::{self, Read, Write},
    mem::{offset_of, size_of, size_of_val},
    os::windows::io::AsRawHandle,
    ptr::copy_nonoverlapping,
    thread,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions, OpenOptionsExt};
use sha2::{Digest, Sha256};
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, HANDLE},
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_BASIC_INFO, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES,
        FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FileBasicInfo,
        FileDispositionInfo, FileRenameInfo, GetFileInformationByHandle,
        GetFileInformationByHandleEx, GetFinalPathNameByHandleW, SetFileInformationByHandle,
    },
    System::{
        IO::DeviceIoControl,
        Ioctl::{FSCTL_READ_FILE_USN_DATA, READ_FILE_USN_DATA, USN_RECORD_V2, USN_RECORD_V3},
    },
};

use super::{
    Directory, DirectoryChange, DirectoryEntry, DirectoryFile, DirectoryListing,
    DirectorySelection, EntryKind, Exclusions, MAX_COLLECTION_ENTRIES, MAX_DEPTH, VersionBasis,
    component, reserved_root,
};
use crate::{Error, Result};

const MAX_ENTRIES: usize = 2_000;
const STATISTICS_BATCH_SIZE: usize = 1_024;
const SHARE_STABLE_NAME: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;

fn operation_error(message: &'static str, error: io::Error) -> Error {
    match error.kind() {
        io::ErrorKind::AlreadyExists => {
            Error::Invalid("A file or folder with that name already exists")
        }
        io::ErrorKind::NotFound => Error::DirectoryChanged,
        _ if error.raw_os_error() == Some(145) => {
            Error::Invalid("Delete a folder only after it is empty")
        }
        _ => Error::DirectoryIo(message, error.raw_os_error().unwrap_or_default()),
    }
}

struct Folder(Vec<Dir>);

pub(super) fn canonical_folder(root: &Dir, folder: &[String]) -> Result<Vec<String>> {
    Folder::open(root, folder)?.canonical_components()
}

impl Folder {
    fn open(root: &Dir, components: &[String]) -> Result<Self> {
        if components.len() > MAX_DEPTH {
            return Err(Error::Invalid(
                "Directory nesting exceeds the supported depth",
            ));
        }
        // The project root was opened by cap-std without FILE_SHARE_DELETE.
        let root = root.try_clone()?;
        if inspect(root.as_raw_handle())?.kind != EntryKind::Folder {
            return Err(Error::Invalid("Project root is not a regular directory"));
        }
        let mut folder = Self(vec![root]);
        for (depth, name) in components.iter().enumerate() {
            component(name, depth == 0)?;
            let child = open_entry(folder.current(), name, GENERIC_READ, SHARE_STABLE_NAME)?;
            if depth == 0 {
                check_root_entry(child.as_raw_handle())?;
            }
            if inspect(child.as_raw_handle())?.kind != EntryKind::Folder {
                return Err(Error::Invalid("Choose a regular project folder"));
            }
            folder.0.push(Dir::from_std_file(child.into_std()));
        }
        Ok(folder)
    }

    fn current(&self) -> &Dir {
        self.0.last().expect("the root handle is pinned")
    }

    fn canonical_components(&self) -> Result<Vec<String>> {
        self.0
            .iter()
            .skip(1)
            .map(|child| {
                let path = final_path(child.as_raw_handle())?;
                String::from_utf16(
                    path.rsplit(|code| *code == b'\\' as u16)
                        .next()
                        .unwrap_or_default(),
                )
                .map_err(|_| Error::Invalid("Unsupported folder name encoding"))
            })
            .collect()
    }
}

fn open_entry(parent: &Dir, name: &str, access: u32, sharing: u32) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    options
        .access_mode(access)
        .share_mode(sharing)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    parent
        .open_with(name, &options)
        .map_err(|error| operation_error("Could not open the project entry", error))
}

fn final_path(handle: HANDLE) -> Result<Vec<u16>> {
    let mut name = vec![0u16; 512];
    loop {
        let length =
            unsafe { GetFinalPathNameByHandleW(handle, name.as_mut_ptr(), name.len() as u32, 0) }
                as usize;
        if length == 0 {
            return Err(io::Error::last_os_error().into());
        }
        if length >= name.len() {
            if length >= 32_768 {
                return Err(Error::Invalid(
                    "Project entry path exceeds the supported length",
                ));
            }
            name.resize(length + 1, 0);
            continue;
        }
        name.truncate(length);
        return Ok(name);
    }
}

fn check_root_entry(handle: HANDLE) -> Result<()> {
    // The normalized name also detects DOS aliases of a protected entry.
    let name = final_path(handle)?;
    let leaf = name
        .rsplit(|code| *code == b'\\' as u16)
        .next()
        .unwrap_or_default();
    if reserved_root(&String::from_utf16_lossy(leaf)) {
        return Err(Error::Invalid(
            "Forge storage is outside the writable project tree",
        ));
    }
    Ok(())
}
struct Metadata {
    kind: EntryKind,
    bytes: u64,
    version: String,
}

fn entry_info(
    handle: HANDLE,
    allow_hard_links: bool,
) -> Result<(BY_HANDLE_FILE_INFORMATION, EntryKind, u64)> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    let directory = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (!allow_hard_links && !directory && info.nNumberOfLinks != 1)
    {
        return Err(Error::Invalid(
            "Linked entries are unavailable in Directory",
        ));
    }
    let bytes = (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow);
    let kind = if directory {
        EntryKind::Folder
    } else {
        EntryKind::File
    };
    Ok((info, kind, bytes))
}

fn inspect(handle: HANDLE) -> Result<Metadata> {
    inspect_with_hard_links(handle, false)
}

fn inspect_with_hard_links(handle: HANDLE, allow_hard_links: bool) -> Result<Metadata> {
    let (info, kind, bytes) = entry_info(handle, allow_hard_links)?;
    let mut times = FILE_BASIC_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileBasicInfo,
            (&raw mut times).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    let mut fingerprint = Sha256::new();
    for value in [
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.dwFileAttributes,
    ] {
        fingerprint.update(value.to_le_bytes());
    }
    for time in [times.CreationTime, times.LastWriteTime, times.ChangeTime] {
        fingerprint.update(time.to_le_bytes());
    }
    fingerprint.update(bytes.to_le_bytes());
    Ok(Metadata {
        kind,
        bytes,
        version: format!("{:x}", fingerprint.finalize()),
    })
}

pub(super) fn fingerprint_regular(file: &File, allow_hard_links: bool) -> Result<(u64, String)> {
    let info = inspect_with_hard_links(file.as_raw_handle(), allow_hard_links)?;
    if info.kind != EntryKind::File {
        return Err(Error::Invalid("Choose a regular file"));
    }
    Ok((info.bytes, info.version))
}

fn change_sequence(handle: HANDLE) -> Option<i64> {
    let version = READ_FILE_USN_DATA {
        MinMajorVersion: 2,
        MaxMajorVersion: 3,
    };
    let mut record = [0u8; 1024];
    let mut length = 0;
    // A synchronous control call reads the last journal sequence for this open entry.
    if unsafe {
        DeviceIoControl(
            handle,
            FSCTL_READ_FILE_USN_DATA,
            (&raw const version).cast(),
            size_of::<READ_FILE_USN_DATA>() as u32,
            record.as_mut_ptr().cast(),
            record.len() as u32,
            &mut length,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return None;
    }
    let record = record.get(..length as usize)?;
    let offset = match u16::from_le_bytes(record.get(4..6)?.try_into().ok()?) {
        2 => offset_of!(USN_RECORD_V2, Usn),
        3 => offset_of!(USN_RECORD_V3, Usn),
        _ => return None,
    };
    let sequence = i64::from_le_bytes(record.get(offset..offset + 8)?.try_into().ok()?);
    (sequence > 0).then_some(sequence)
}

fn mutation_metadata(parent: &Dir, name: &str, file: &File) -> Result<Metadata> {
    let mut meta = inspect(file.as_raw_handle())?;
    if meta.kind != EntryKind::File {
        return Ok(meta);
    }
    let mut fingerprint = Sha256::new();
    if let Some(sequence) = change_sequence(file.as_raw_handle()) {
        fingerprint.update(b"forge.directory.mutation.usn.v1");
        fingerprint.update(sequence.to_le_bytes());
    } else {
        // The first handle pins the name. A second handle denies writers during the read
        // and shares DELETE so it can coexist with our own mutation handle.
        let mut reader = open_entry(
            parent,
            name,
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_DELETE,
        )?;
        meta = inspect(reader.as_raw_handle())?;
        fingerprint.update(b"forge.directory.mutation.content.v1");
        if io::copy(&mut reader, &mut fingerprint)? != meta.bytes {
            return Err(Error::DirectoryChanged);
        }
    }
    fingerprint.update(meta.version.as_bytes());
    meta.version = format!("{:x}", fingerprint.finalize());
    Ok(meta)
}

pub(super) fn list(
    root: &Dir,
    components: &[String],
    basis: VersionBasis,
) -> Result<DirectoryListing> {
    let folder = Folder::open(root, components)?;
    let current = folder.current();
    let mut entries = list_current(current, components.is_empty(), basis, None)?;
    entries
        .sort_by_cached_key(|entry| (entry.kind != EntryKind::Folder, entry.name.to_lowercase()));
    Ok(DirectoryListing {
        folder_version: inspect(current.as_raw_handle())?.version,
        entries,
    })
}

fn list_current(
    current: &Dir,
    at_root: bool,
    basis: VersionBasis,
    rules: Option<&Exclusions>,
) -> Result<Vec<DirectoryEntry>> {
    let mut names = Vec::new();
    for entry in current.entries()? {
        let name = entry?.file_name();
        if skip_entry(&name, at_root, rules) {
            continue;
        }
        if names.len() >= MAX_ENTRIES {
            return Err(Error::Invalid(
                "This folder exceeds the Directory listing limit",
            ));
        }
        names.push(name);
    }
    read_entries(current, at_root, basis, &names)
}

fn skip_entry(name: &OsStr, at_root: bool, rules: Option<&Exclusions>) -> bool {
    name.to_str().is_some_and(|name| {
        (at_root && reserved_root(name))
            || rules
                .and_then(|rule| rule.child(name))
                .is_some_and(|child| child.excluded)
    })
}

fn read_entries(
    current: &Dir,
    at_root: bool,
    basis: VersionBasis,
    names: &[std::ffi::OsString],
) -> Result<Vec<DirectoryEntry>> {
    let read = |name: &std::ffi::OsString| read_entry(current, name, at_root, basis);
    // Large folders amortize the workers; most tree branches use the same thread.
    let workers = thread::available_parallelism()
        .map_or(1, |count| count.get())
        .min(4);
    if names.len() < 256 || workers < 2 || matches!(basis, VersionBasis::Mutation) {
        return Ok(names.iter().map(read).collect());
    }
    thread::scope(|scope| {
        let batches: Vec<_> = names
            .chunks(names.len().div_ceil(workers))
            .map(|chunk| scope.spawn(move || chunk.iter().map(read).collect::<Vec<_>>()))
            .collect();
        let mut entries = Vec::with_capacity(names.len());
        for batch in batches {
            entries.extend(
                batch
                    .join()
                    .map_err(|_| Error::Invalid("Could not index the Directory folder"))?,
            );
        }
        Ok(entries)
    })
}

fn read_entry(
    current: &Dir,
    raw_name: &OsStr,
    at_root: bool,
    basis: VersionBasis,
) -> DirectoryEntry {
    let name = raw_name.to_string_lossy().into_owned();
    let metadata = (|| {
        let name = raw_name
            .to_str()
            .ok_or(Error::Invalid("Unsupported filename encoding"))?;
        component(name, at_root)?;
        let file = open_entry(current, name, FILE_READ_ATTRIBUTES, SHARE_STABLE_NAME)?;
        let meta = match basis {
            VersionBasis::Statistics => {
                let (_, kind, bytes) = entry_info(file.as_raw_handle(), false)?;
                return Ok((kind, bytes, None));
            }
            VersionBasis::Browse | VersionBasis::Metadata => inspect(file.as_raw_handle()),
            VersionBasis::Mutation => mutation_metadata(current, name, &file),
        }?;
        let version = if matches!(basis, VersionBasis::Browse) {
            format!("browse:{}", meta.version)
        } else {
            meta.version
        };
        Ok((meta.kind, meta.bytes, Some(version)))
    })();
    match metadata {
        Ok((kind, bytes, version)) => DirectoryEntry {
            name,
            kind,
            bytes: (kind == EntryKind::File).then_some(bytes),
            version,
        },
        Err::<_, Error>(_) => DirectoryEntry {
            name,
            kind: EntryKind::Unavailable,
            bytes: None,
            version: None,
        },
    }
}

pub(super) fn walk(
    root: &Dir,
    directory: &Directory,
    basis: VersionBasis,
    mut visit: impl FnMut(&[String], DirectoryEntry) -> Result<()>,
) -> Result<()> {
    let rules = Exclusions::new(&directory.excluded_folders);
    if rules
        .at(&directory.folder)
        .is_some_and(|rule| rule.excluded)
    {
        return Ok(());
    }
    let start = Folder::open(root, &directory.folder)?;
    let selected_rules = if rules.children.is_empty() {
        None
    } else {
        rules.at(&start.canonical_components()?)
    };
    if selected_rules.is_some_and(|rule| rule.excluded) {
        return Ok(());
    }
    walk_folder(
        start.current(),
        &mut directory.folder.clone(),
        basis,
        selected_rules,
        &mut visit,
    )
}

fn walk_folder(
    current: &Dir,
    path: &mut Vec<String>,
    basis: VersionBasis,
    rules: Option<&Exclusions>,
    visit: &mut impl FnMut(&[String], DirectoryEntry) -> Result<()>,
) -> Result<()> {
    let at_root = path.is_empty();
    let mut walk_entry = |entry: DirectoryEntry| {
        let child =
            (entry.kind == EntryKind::Folder && path.len() < MAX_DEPTH).then(|| entry.name.clone());
        visit(path, entry)?;
        if let Some(name) = child {
            let opened = open_entry(current, &name, GENERIC_READ, SHARE_STABLE_NAME)?;
            if at_root {
                check_root_entry(opened.as_raw_handle())?;
            }
            if entry_info(opened.as_raw_handle(), false)?.1 != EntryKind::Folder {
                return Err(Error::DirectoryChanged);
            }
            let child_rules = rules.and_then(|rule| rule.child(&name));
            path.push(name);
            walk_folder(
                &Dir::from_std_file(opened.into_std()),
                path,
                basis,
                child_rules,
                visit,
            )?;
            path.pop();
        }
        Ok(())
    };
    if !matches!(basis, VersionBasis::Statistics) {
        return list_current(current, at_root, basis, rules)?
            .into_iter()
            .try_for_each(walk_entry);
    }

    // Totals can scan past the listing limit while retaining only one batch per folder.
    let mut names = Vec::new();
    for entry in current.entries()? {
        let name = entry?.file_name();
        if skip_entry(&name, at_root, rules) {
            continue;
        }
        names.push(name);
        if names.len() == STATISTICS_BATCH_SIZE {
            read_entries(current, at_root, basis, &names)?
                .into_iter()
                .try_for_each(&mut walk_entry)?;
            names.clear();
        }
    }
    read_entries(current, at_root, basis, &names)?
        .into_iter()
        .try_for_each(walk_entry)
}

pub(super) fn selection_version(root: &Dir, entry: &DirectorySelection) -> Result<String> {
    let folder = Folder::open(root, &entry.parent)?;
    let (file, metadata) = read_source(folder.current(), entry, true)?;
    if entry.version.starts_with("browse:") {
        return Ok(mutation_metadata(folder.current(), &entry.name, &file)?.version);
    }
    Ok(metadata.version)
}

fn check_version(meta: &Metadata, expected: &str) -> Result<()> {
    if meta.version != expected {
        return Err(Error::DirectoryChanged);
    }
    Ok(())
}

fn read_source(
    folder: &Dir,
    entry: &DirectorySelection,
    allow_browse: bool,
) -> Result<(File, Metadata)> {
    component(&entry.name, entry.parent.is_empty())?;
    let file = open_entry(folder, &entry.name, GENERIC_READ, FILE_SHARE_READ)?;
    if entry.parent.is_empty() {
        check_root_entry(file.as_raw_handle())?;
    }
    let browse = allow_browse
        .then(|| entry.version.strip_prefix("browse:"))
        .flatten();
    let meta = if let Some(expected) = browse {
        let current = inspect(file.as_raw_handle())?;
        check_version(&current, expected)?;
        current
    } else {
        let current = mutation_metadata(folder, &entry.name, &file)?;
        check_version(&current, &entry.version)?;
        current
    };
    Ok((file, meta))
}

pub(super) fn read_media(
    root: &Dir,
    entry: &DirectorySelection,
    limit: u64,
    output: &mut impl Write,
) -> Result<()> {
    let folder = Folder::open(root, &entry.parent)?;
    let (file, meta) = read_source(folder.current(), entry, true)?;
    if meta.kind != EntryKind::File || meta.bytes > limit {
        return Err(Error::Invalid(
            "Choose a media file within the preview size limit",
        ));
    }
    if io::copy(&mut file.take(meta.bytes + 1), output)? != meta.bytes {
        return Err(Error::DirectoryChanged);
    }
    Ok(())
}

pub(super) fn inspection_file(root: &Dir, expected: &DirectoryFile) -> Result<File> {
    let changed = || {
        Error::Link(
            "SOURCE_CHANGED",
            "The Directory file changed. Check the source again.",
        )
    };
    let (name, parents) = expected.relative_path.split_last().ok_or_else(changed)?;
    let folder = Folder::open(root, parents).map_err(|_| changed())?;
    component(name, parents.is_empty()).map_err(|_| changed())?;
    let file =
        open_entry(folder.current(), name, GENERIC_READ, FILE_SHARE_READ).map_err(|_| changed())?;
    if parents.is_empty() {
        check_root_entry(file.as_raw_handle()).map_err(|_| changed())?;
    }
    let live = inspect(file.as_raw_handle()).map_err(|_| changed())?;
    if live.kind != EntryKind::File
        || live.version != expected.fingerprint
        || live.bytes != expected.bytes
    {
        return Err(changed());
    }
    Ok(file)
}

pub(super) fn read_file(
    root: &Dir,
    expected: &DirectoryFile,
    limit: u64,
    output: &mut impl Write,
    mut checkpoint: impl FnMut() -> Result<()>,
) -> Result<String> {
    let changed = || {
        Error::Link(
            "SOURCE_CHANGED",
            "The Directory file changed. Check the source and choose it again.",
        )
    };
    let (name, parents) = expected.relative_path.split_last().ok_or_else(changed)?;
    checkpoint()?;
    let folder = Folder::open(root, parents).map_err(|_| changed())?;
    component(name, parents.is_empty()).map_err(|_| changed())?;
    // Deny writers and deletion during the read. Every ancestor stays pinned by Folder.
    let mut file =
        open_entry(folder.current(), name, GENERIC_READ, FILE_SHARE_READ).map_err(|_| changed())?;
    if parents.is_empty() {
        check_root_entry(file.as_raw_handle()).map_err(|_| changed())?;
    }
    let inspect_file = |file: &File| {
        let live = inspect(file.as_raw_handle()).map_err(|_| changed())?;
        if live.kind != EntryKind::File
            || live.version != expected.fingerprint
            || live.bytes != expected.bytes
        {
            return Err(changed());
        }
        Ok(())
    };
    inspect_file(&file)?;
    if expected.bytes > limit || expected.bytes > crate::assets::MAX_FILE_BYTES {
        return Err(Error::Link(
            "LIMIT_EXCEEDED",
            "The Directory file exceeds the reading limit",
        ));
    }
    let mut remaining = expected.bytes;
    let (bytes, sha) =
        crate::assets::copy_and_hash_progress(&mut file, output, &mut remaining, |_| checkpoint())?;
    inspect_file(&file)?;
    if bytes != expected.bytes
        || expected
            .sha256
            .as_ref()
            .is_some_and(|previous| previous != &sha)
    {
        return Err(changed());
    }
    Ok(sha)
}

fn mutation_source(folder: &Dir, name: &str, version: &str, at_root: bool) -> Result<File> {
    component(name, at_root)?;
    let file = open_entry(folder, name, DELETE | FILE_READ_ATTRIBUTES, FILE_SHARE_READ)?;
    if at_root {
        check_root_entry(file.as_raw_handle())?;
    }
    check_version(&mutation_metadata(folder, name, &file)?, version)?;
    Ok(file)
}

fn rename(source: &File, destination: &Dir, name: &str) -> Result<()> {
    let mut target = final_path(destination.as_raw_handle())?;
    target.push(b'\\' as u16);
    target.extend(name.encode_utf16());
    let prefix = offset_of!(FILE_RENAME_INFO, FileName);
    let length = prefix + size_of_val(target.as_slice()) + size_of::<u16>();
    let mut bytes = vec![0u64; length.div_ceil(size_of::<u64>())];
    let info = bytes.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The destination path comes from the pinned folder, with one checked leaf appended.
    // The zero-initialized buffer supplies the required alignment, terminator and no-replace flag.
    if unsafe {
        (*info).FileNameLength = size_of_val(target.as_slice()) as u32;
        copy_nonoverlapping(
            target.as_ptr(),
            bytes.as_mut_ptr().cast::<u8>().add(prefix).cast(),
            target.len(),
        );
        SetFileInformationByHandle(
            source.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            length as u32,
        ) == 0
    } {
        return Err(operation_error(
            "Could not rename or move the project entry",
            io::Error::last_os_error(),
        ));
    }
    Ok(())
}

fn create_file(folder: &Dir, name: &str) -> Result<File> {
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    folder
        .open_with(name, &options)
        .map_err(|error| operation_error("Could not create the project file", error))
}

fn copy_entry(
    source: File,
    meta: Metadata,
    destination: &Dir,
    name: &str,
    depth: usize,
    remaining: &mut usize,
) -> Result<()> {
    if *remaining == 0 {
        return Err(Error::Invalid("Directory copy supports up to 5000 entries"));
    }
    *remaining -= 1;
    if meta.kind == EntryKind::File {
        let mut output = create_file(destination, name)?;
        if io::copy(&mut source.take(meta.bytes.saturating_add(1)), &mut output)? != meta.bytes {
            return Err(Error::DirectoryChanged);
        }
        output.sync_all()?;
        return Ok(());
    }
    if depth >= MAX_DEPTH {
        return Err(Error::Invalid(
            "Directory nesting exceeds the supported depth",
        ));
    }
    destination.create_dir(name)?;
    let target = destination.open_dir_nofollow(name)?;
    let folder = Dir::from_std_file(source.into_std());
    for child in folder.entries()? {
        let name = child?.file_name();
        let name = name
            .to_str()
            .ok_or(Error::Invalid("Unsupported filename encoding"))?;
        component(name, false)?;
        let file = open_entry(&folder, name, GENERIC_READ, FILE_SHARE_READ)?;
        let child = inspect(file.as_raw_handle())?;
        copy_entry(file, child, &target, name, depth + 1, remaining)?;
    }
    check_version(&inspect(folder.as_raw_handle())?, &meta.version)
}

fn copy_to(
    root: &Dir,
    entry: &DirectorySelection,
    destination: &[String],
    destination_version: &str,
    new_name: &str,
) -> Result<()> {
    component(new_name, destination.is_empty())?;
    let parent = Folder::open(root, &entry.parent)?;
    let target = Folder::open(root, destination)?;
    let (source, meta) = read_source(parent.current(), entry, false)?;
    if meta.kind == EntryKind::Folder {
        let source_path = final_path(source.as_raw_handle())?;
        let target_path = final_path(target.current().as_raw_handle())?;
        if target_path == source_path
            || target_path
                .strip_prefix(source_path.as_slice())
                .is_some_and(|suffix| suffix.first() == Some(&(b'\\' as u16)))
        {
            return Err(Error::Invalid("Choose a folder outside the copied folder"));
        }
    }
    check_version(
        &inspect(target.current().as_raw_handle())?,
        destination_version,
    )?;
    let storage = root.open_dir_nofollow(".forge")?;
    let stage_name = format!("directory-copy-{}", uuid::Uuid::new_v4());
    storage.create_dir(&stage_name)?;
    let outcome = (|| {
        let stage = storage.open_dir_nofollow(&stage_name)?;
        let mut remaining = MAX_COLLECTION_ENTRIES;
        copy_entry(
            source,
            meta,
            &stage,
            "entry",
            destination.len(),
            &mut remaining,
        )?;
        let staged = open_entry(
            &stage,
            "entry",
            DELETE | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ,
        )?;
        check_version(
            &inspect(target.current().as_raw_handle())?,
            destination_version,
        )?;
        rename(&staged, target.current(), new_name)
    })();
    let _ = storage.remove_dir_all(&stage_name);
    outcome
}

pub(super) fn change(root: &Dir, action: DirectoryChange) -> Result<()> {
    match action {
        DirectoryChange::CreateFolder {
            parent,
            folder_version,
            name,
        } => {
            component(&name, parent.is_empty())?;
            if parent.len() >= MAX_DEPTH {
                return Err(Error::Invalid(
                    "Directory nesting exceeds the supported depth",
                ));
            }
            let folder = Folder::open(root, &parent)?;
            check_version(&inspect(folder.current().as_raw_handle())?, &folder_version)?;
            folder
                .current()
                .create_dir(name)
                .map_err(|error| operation_error("Could not create the project folder", error))?;
        }
        DirectoryChange::CreateFile {
            parent,
            folder_version,
            name,
        } => {
            component(&name, parent.is_empty())?;
            let folder = Folder::open(root, &parent)?;
            check_version(&inspect(folder.current().as_raw_handle())?, &folder_version)?;
            create_file(folder.current(), &name)?;
        }
        DirectoryChange::Rename {
            parent,
            name,
            version,
            new_name,
        } => {
            component(&new_name, parent.is_empty())?;
            let folder = Folder::open(root, &parent)?;
            let file = mutation_source(folder.current(), &name, &version, parent.is_empty())?;
            rename(&file, folder.current(), &new_name)?;
        }
        DirectoryChange::Move {
            parent,
            name,
            version,
            destination,
            destination_version,
        } => {
            component(&name, destination.is_empty())?;
            if parent == destination {
                return Err(Error::Invalid("Choose a different destination folder"));
            }
            let source = Folder::open(root, &parent)?;
            let target = Folder::open(root, &destination)?;
            check_version(
                &inspect(target.current().as_raw_handle())?,
                &destination_version,
            )?;
            let file = mutation_source(source.current(), &name, &version, parent.is_empty())?;
            rename(&file, target.current(), &name)?;
        }
        DirectoryChange::Copy {
            entry,
            destination,
            destination_version,
            new_name,
        } => {
            copy_to(root, &entry, &destination, &destination_version, &new_name)?;
        }
        DirectoryChange::Delete {
            parent,
            name,
            version,
        } => {
            let folder = Folder::open(root, &parent)?;
            let file = mutation_source(folder.current(), &name, &version, parent.is_empty())?;
            let info = FILE_DISPOSITION_INFO { DeleteFile: true };
            // The kernel rejects nonempty directories and the deletion applies to this open entry.
            if unsafe {
                SetFileInformationByHandle(
                    file.as_raw_handle(),
                    FileDispositionInfo,
                    (&raw const info).cast(),
                    size_of_val(&info) as u32,
                ) == 0
            } {
                return Err(operation_error(
                    "Could not delete the project entry",
                    io::Error::last_os_error(),
                ));
            }
        }
    }
    Ok(())
}
