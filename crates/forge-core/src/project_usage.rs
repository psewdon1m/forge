use std::{
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, MetadataExt, OpenOptions, OpenOptionsExt},
};
use serde::Serialize;
use windows_sys::Win32::{
    Foundation::{FILETIME, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_ATTRIBUTE_SPARSE_FILE, FILE_COMPRESSION_INFO, FILE_READ_ATTRIBUTES,
        FILE_STANDARD_INFO, FileCompressionInfo, FileStandardInfo, GetFileInformationByHandle,
        GetFileInformationByHandleEx,
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2,
        },
        Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};

pub(super) fn command(mut args: impl Iterator<Item = OsString>) -> Option<io::Result<()>> {
    let mode = args.next()?;
    match mode.to_str()? {
        "--project-processes" => Some((|| {
            let roots = args
                .map(|arg| {
                    arg.to_str()
                        .and_then(|value| value.parse::<u32>().ok())
                        .filter(|&pid| pid > 0)
                        .ok_or_else(|| {
                            io::Error::new(io::ErrorKind::InvalidInput, "Invalid process ID")
                        })
                })
                .collect::<io::Result<HashSet<_>>>()?;
            Ok(serde_json::to_writer(
                io::stdout().lock(),
                &process_usage(roots)?,
            )?)
        })()),
        "--project-disk" => Some((|| {
            let directory = args.next().ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "Project folder required")
            })?;
            Ok(serde_json::to_writer(
                io::stdout().lock(),
                &disk_usage(Path::new(&directory))?,
            )?)
        })()),
        _ => None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessUsage {
    pid: u32,
    created: String,
    cpu_ticks: u64,
    resident_bytes: Option<usize>,
}

fn process_usage(mut pids: HashSet<u32>) -> io::Result<Vec<ProcessUsage>> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut children = HashMap::<u32, Vec<u32>>::new();
    let mut valid = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
    while valid != 0 {
        children
            .entry(entry.th32ParentProcessID)
            .or_default()
            .push(entry.th32ProcessID);
        valid = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
    }
    let mut pending: Vec<_> = pids.iter().copied().collect();
    while let Some(parent) = pending.pop() {
        for child in children.remove(&parent).unwrap_or_default() {
            if pids.insert(child) {
                pending.push(child);
            }
        }
    }
    Ok(pids.into_iter().filter_map(read_process).collect())
}

fn read_process(pid: u32) -> Option<ProcessUsage> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return None;
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let raw = handle.as_raw_handle();
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    if unsafe { GetProcessTimes(raw, &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
        return None;
    }
    let ticks =
        |time: FILETIME| u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime);
    let mut private = PROCESS_MEMORY_COUNTERS_EX2::default();
    let bytes = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
    let resident_bytes =
        if unsafe { K32GetProcessMemoryInfo(raw, (&raw mut private).cast(), bytes) } != 0 {
            Some(private.PrivateWorkingSetSize)
        } else {
            let mut memory = PROCESS_MEMORY_COUNTERS::default();
            let bytes = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            (unsafe { K32GetProcessMemoryInfo(raw, &mut memory, bytes) } != 0)
                .then_some(memory.WorkingSetSize)
        };
    Some(ProcessUsage {
        pid,
        created: ticks(created).to_string(),
        cpu_ticks: ticks(kernel) + ticks(user),
        resident_bytes,
    })
}

#[derive(Default, Serialize)]
struct DiskUsage {
    bytes: u64,
    partial: bool,
}

fn disk_usage(path: &Path) -> io::Result<DiskUsage> {
    let (parent, name) = path
        .parent()
        .zip(path.file_name())
        .filter(|_| path.is_absolute())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid project folder"))?;
    let root = Dir::open_ambient_dir(parent, ambient_authority())?.open_dir_nofollow(name)?;
    let entries = root.entries()?;
    let mut stack = vec![(root, entries)];
    let mut usage = DiskUsage::default();
    let mut hard_links = HashSet::new();
    while let Some((dir, entries)) = stack.last_mut() {
        let Some(entry) = entries.next() else {
            stack.pop();
            continue;
        };
        let next = (|| {
            let name = entry?.file_name();
            let info = dir.symlink_metadata(&name)?;
            if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Ok::<_, io::Error>(None);
            }
            if info.is_dir() {
                let child = dir.open_dir_nofollow(&name)?;
                let entries = child.entries()?;
                return Ok(Some((child, entries)));
            }
            if info.is_file() {
                usage.bytes =
                    usage
                        .bytes
                        .saturating_add(file_allocation(dir, &name, &mut hard_links)?);
            }
            Ok(None)
        })();
        match next {
            Ok(Some(child)) => stack.push(child),
            Ok(None) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => usage.partial = true,
        }
    }
    Ok(usage)
}

fn file_allocation(
    dir: &Dir,
    name: &OsStr,
    hard_links: &mut HashSet<(u32, u32, u32)>,
) -> io::Result<u64> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .access_mode(FILE_READ_ATTRIBUTES)
        .follow(FollowSymlinks::No);
    let file = dir.open_with(name, &options)?;
    let attributes = file.metadata()?.file_attributes();
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Ok(0);
    }
    let handle = file.as_raw_handle();
    let mut info = FILE_STANDARD_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileStandardInfo,
            (&raw mut info).cast(),
            size_of::<FILE_STANDARD_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut allocation = info.AllocationSize;
    if attributes & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_SPARSE_FILE) != 0 {
        let mut compressed = FILE_COMPRESSION_INFO::default();
        if unsafe {
            GetFileInformationByHandleEx(
                handle,
                FileCompressionInfo,
                (&raw mut compressed).cast(),
                size_of::<FILE_COMPRESSION_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        allocation = compressed.CompressedFileSize;
    }
    if info.NumberOfLinks > 1 {
        let mut identity = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(handle, &mut identity) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if !hard_links.insert((
            identity.dwVolumeSerialNumber,
            identity.nFileIndexHigh,
            identity.nFileIndexLow,
        )) {
            return Ok(0);
        }
    }
    Ok(allocation.max(0) as u64)
}
