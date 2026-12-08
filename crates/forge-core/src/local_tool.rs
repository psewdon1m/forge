use crate::Result;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) fn executable(variable: &str, basename: &str) -> Option<PathBuf> {
    let name = format!("{basename}{}", std::env::consts::EXE_SUFFIX);
    if let Some(path) = std::env::var_os(variable).map(PathBuf::from) {
        return (path.is_absolute() && path.is_file()).then_some(path);
    }
    let installed = std::env::current_exe().ok().and_then(|file| {
        let home = file.parent()?.join("metadata-tools");
        let bundled = match basename {
            "7z" => home.join("file-intelligence").join("7zip").join(&name),
            "usd-python" => home
                .join("file-intelligence")
                .join("openusd")
                .join("python.exe"),
            _ => home.join(&name),
        };
        Some(bundled)
    });
    if let Some(path) = installed.filter(|path| path.is_file()) {
        return Some(path);
    }
    if basename == "usd-python" {
        return None;
    }
    std::env::var_os("PATH").and_then(|path| {
        std::env::split_paths(&path)
            .filter(|directory| directory.is_absolute())
            .map(|directory| directory.join(&name))
            .find(|file| file.is_file())
    })
}

pub(crate) struct Scratch {
    pub directory: PathBuf,
    pub file: PathBuf,
    lease: Option<PathBuf>,
}

pub(crate) fn private_work_root() -> Result<Option<PathBuf>> {
    let Some(root) = std::env::var_os("FORGE_PRIVATE_WORK_ROOT").map(PathBuf::from) else {
        return Ok(None);
    };
    let unavailable = || {
        crate::Error::Link(
            "PRIVACY_WORK_UNAVAILABLE",
            "The private workspace is unavailable",
        )
    };
    if !root.is_absolute()
        || root
            .file_name()
            .is_none_or(|name| name != "privacy-work-v1")
    {
        return Err(unavailable());
    }
    let metadata = fs::symlink_metadata(&root).map_err(|_| unavailable())?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(unavailable());
    }
    let resolved = fs::canonicalize(&root).map_err(|_| unavailable())?;
    let parent =
        fs::canonicalize(root.parent().ok_or_else(unavailable)?).map_err(|_| unavailable())?;
    if resolved.parent() != Some(parent.as_path()) || resolved.file_name() != root.file_name() {
        return Err(unavailable());
    }
    Ok(Some(resolved))
}

impl Scratch {
    pub fn new(name: &str, bytes: &[u8]) -> Result<Self> {
        let scratch = Self::empty(name)?;
        fs::write(&scratch.file, bytes)?;
        Ok(scratch)
    }

    pub(crate) fn empty(name: &str) -> Result<Self> {
        let root = private_work_root()?;
        let managed = root.is_some();
        let prefix = if managed { "work" } else { "forge-tool" };
        let parent = root
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("{prefix}-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        builder.recursive(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&parent)?;
        let directory = if managed {
            parent.join("payload")
        } else {
            parent.clone()
        };
        let extension = Path::new(name)
            .extension()
            .and_then(|part| part.to_str())
            .filter(|part| {
                part.len() <= 12 && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
            })
            .unwrap_or("bin");
        let scratch = Self {
            file: directory.join(format!("input.{extension}")),
            directory,
            lease: managed.then_some(parent),
        };
        if let Some(lease) = &scratch.lease {
            let marker = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(lease.join(".owner.json"))?;
            serde_json::to_writer(
                &marker,
                &serde_json::json!({ "version": 1, "pid": std::process::id() }),
            )?;
            marker.sync_all()?;
            builder.create(&scratch.directory)?;
        }
        Ok(scratch)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(lease) = &self.lease {
            if fs::canonicalize(lease).as_deref().ok() != Some(lease.as_path()) {
                return;
            }
            match fs::canonicalize(&self.directory) {
                Ok(resolved) if resolved == self.directory => {
                    if fs::remove_dir_all(&self.directory).is_err() {
                        return;
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                _ => return,
            }
            let _ = fs::remove_file(lease.join(".owner.json"));
            let _ = fs::remove_dir(lease);
            return;
        }
        let _ = fs::remove_file(&self.file);
        let _ = fs::remove_dir(&self.directory);
    }
}

pub(crate) fn run_raw(
    program: &Path,
    directory: &Path,
    args: &[&str],
    input: Stdio,
    limits: (Duration, u64),
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<Option<Vec<u8>>> {
    Ok(
        match run_bounded(program, directory, args, input, limits, checkpoint)? {
            ToolOutput::Complete(bytes) => Some(bytes),
            _ => None,
        },
    )
}

pub(crate) enum ToolOutput {
    Complete(Vec<u8>),
    OutputLimit,
    TimedOut,
    Failed,
}

pub(crate) fn run_bounded(
    program: &Path,
    directory: &Path,
    args: &[&str],
    input: Stdio,
    limits: (Duration, u64),
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<ToolOutput> {
    let (deadline, output_limit) = limits;
    checkpoint()?;
    #[cfg(windows)]
    let verbatim_program;
    #[cfg(windows)]
    let program = {
        use std::os::windows::ffi::OsStrExt;

        if program.is_absolute() && program.as_os_str().encode_wide().count() >= 260 {
            // Windows returns a verbatim path here, which CreateProcess can open
            // even when a packaged executable exceeds the ordinary path limit.
            let Ok(path) = fs::canonicalize(program) else {
                return Ok(ToolOutput::Failed);
            };
            verbatim_program = path;
            verbatim_program.as_path()
        } else {
            program
        }
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(directory)
        .env_clear()
        .env("TEMP", directory)
        .env("TMP", directory)
        .env("HOME", directory)
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        for name in ["SystemRoot", "WINDIR"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let Ok(mut child) = command.spawn() else {
        return Ok(ToolOutput::Failed);
    };
    #[cfg(windows)]
    let Some(job) = limit_child(&child) else {
        terminate(&mut child);
        return Ok(ToolOutput::Failed);
    };
    let stdout = child.stdout.take().expect("piped stdout");
    let start = Instant::now();
    let output = thread::scope(|scope| {
        let reader = scope.spawn(move || {
            let mut output = Vec::new();
            stdout.take(output_limit + 1).read_to_end(&mut output)?;
            Ok::<_, io::Error>(output)
        });
        let status = loop {
            if let Err(error) = checkpoint() {
                terminate(&mut child);
                break Err(error);
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    break Ok(if status.success() {
                        ToolOutput::Complete(Vec::new())
                    } else {
                        ToolOutput::Failed
                    });
                }
                Ok(None) if start.elapsed() < deadline => thread::sleep(Duration::from_millis(12)),
                Ok(None) => {
                    terminate(&mut child);
                    break Ok(ToolOutput::TimedOut);
                }
                Err(_) => {
                    terminate(&mut child);
                    break Ok(ToolOutput::Failed);
                }
            }
        };
        #[cfg(windows)]
        drop(job);
        let bytes = reader.join().ok().and_then(|bytes| bytes.ok());
        status.map(|status| match bytes {
            Some(bytes) if bytes.len() as u64 > output_limit => ToolOutput::OutputLimit,
            Some(bytes) if matches!(status, ToolOutput::Complete(_)) => ToolOutput::Complete(bytes),
            _ if matches!(status, ToolOutput::Complete(_)) => ToolOutput::Failed,
            _ => status,
        })
    })?;
    Ok(output)
}

fn terminate(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(windows)]
fn limit_child(child: &Child) -> Option<std::os::windows::io::OwnedHandle> {
    use std::{
        mem::size_of_val,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr::null,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    let handle = unsafe { CreateJobObjectW(null(), null()) };
    if handle.is_null() {
        return None;
    }
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
    limits.BasicLimitInformation.ActiveProcessLimit = 4;
    limits.ProcessMemoryLimit = 384 * 1024 * 1024;
    let configured = unsafe {
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
    } != 0;
    if !configured || unsafe { AssignProcessToJobObject(handle, child.as_raw_handle()) } == 0 {
        return None;
    }
    Some(job)
}
