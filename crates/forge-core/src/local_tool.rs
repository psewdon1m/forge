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
    if basename == "usd-python" {
        if let Some(path) = std::env::var_os("FORGE_MANAGED_OPENUSD_PYTHON").map(PathBuf::from) {
            let ready = path
                .parent()
                .is_some_and(|directory| directory.join("ready").is_file());
            return (path.is_absolute() && ready && path.is_file()).then_some(path);
        }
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

        let length = program.as_os_str().encode_wide().count();
        let python = program.file_name().is_some_and(|name| name == "python.exe");
        if program.is_absolute() && (length >= 260 || python && length >= 248) {
            // Python also loads a versioned DLL beside the executable. Its path
            // can exceed MAX_PATH before the executable itself reaches the limit.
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
    #[cfg(windows)]
    let (mut child, job) = match WindowsWorkerJob::new(384 * 1024 * 1024, 512 * 1024 * 1024, 4)
        .and_then(|job| job.spawn(&mut command).map(|child| (child, job)))
    {
        Ok(running) => running,
        Err(_) => return Ok(ToolOutput::Failed),
    };
    #[cfg(not(windows))]
    let Ok(mut child) = command.spawn() else {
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
struct WindowsWorkerJob(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl WindowsWorkerJob {
    fn new(process_commit: usize, total_commit: usize, processes: u32) -> io::Result<Self> {
        use std::{mem::size_of_val, os::windows::io::FromRawHandle, ptr::null};
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(handle) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_PROCESS_MEMORY
            | JOB_OBJECT_LIMIT_JOB_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = processes;
        limits.ProcessMemoryLimit = process_commit;
        limits.JobMemoryLimit = total_commit;
        if unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(job))
    }

    fn spawn(&self, command: &mut Command) -> io::Result<Child> {
        use std::os::windows::{io::AsRawHandle, process::CommandExt};
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
        let mut child = command
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        let result =
            if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) }
                == 0
            {
                Err(io::Error::last_os_error())
            } else {
                resume_startup_thread(child.id())
            };
        if let Err(error) = result {
            terminate(&mut child);
            return Err(error);
        }
        Ok(child)
    }
}

#[cfg(windows)]
fn resume_startup_thread(pid: u32) -> io::Result<()> {
    use std::{
        mem::{offset_of, size_of},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First,
                Thread32Next,
            },
            Threading::{
                GetProcessIdOfThread, OpenThread, ResumeThread, THREAD_QUERY_LIMITED_INFORMATION,
                THREAD_SUSPEND_RESUME,
            },
        },
    };
    let unavailable =
        || io::Error::other("The Windows worker has no unique suspended startup thread");
    // On the workspace's Rust 1.94 toolchain, Child keeps the initial thread handle private.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let full_size = size_of::<THREADENTRY32>() as u32;
    let owner_end = (offset_of!(THREADENTRY32, th32OwnerProcessID) + size_of::<u32>()) as u32;
    let mut entry = THREADENTRY32 {
        dwSize: full_size,
        ..Default::default()
    };
    if unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut thread_id = None;
    loop {
        if entry.dwSize >= owner_end
            && entry.th32OwnerProcessID == pid
            && thread_id.replace(entry.th32ThreadID).is_some()
        {
            return Err(unavailable());
        }
        entry.dwSize = full_size;
        if unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) } == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                break;
            }
            return Err(error);
        }
    }
    let thread = unsafe {
        OpenThread(
            THREAD_QUERY_LIMITED_INFORMATION | THREAD_SUSPEND_RESUME,
            0,
            thread_id.ok_or_else(unavailable)?,
        )
    };
    if thread.is_null() {
        return Err(io::Error::last_os_error());
    }
    let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
    if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != pid {
        return Err(unavailable());
    }
    match unsafe { ResumeThread(thread.as_raw_handle()) } {
        1 => Ok(()),
        u32::MAX => Err(io::Error::last_os_error()),
        _ => Err(unavailable()),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        sync::mpsc::{self, Receiver},
    };

    const MIB: usize = 1024 * 1024;

    #[test]
    #[ignore = "child process for the Windows job limit test"]
    fn memory_probe_child() {
        let mut input = io::stdin().lock();
        let mut output = io::stdout().lock();
        let mut allocation = Vec::<u8>::new();
        let mut request = [0];
        while input.read_exact(&mut request).is_ok() && request[0] != 0 {
            let accepted = allocation
                .try_reserve_exact(usize::from(request[0]) * MIB)
                .is_ok();
            writeln!(output, "WORKER_MEMORY_PROBE={}", u8::from(accepted)).unwrap();
            output.flush().unwrap();
        }
        std::hint::black_box(allocation);
    }

    fn probe(job: &WindowsWorkerJob) -> (Child, Receiver<bool>) {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--ignored",
                "--exact",
                "local_tool::tests::memory_probe_child",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = job.spawn(&mut command).unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            for line in stdout.lines().map_while(std::result::Result::ok) {
                if let Some(value) = line.strip_prefix("WORKER_MEMORY_PROBE=")
                    && sender.send(value == "1").is_err()
                {
                    break;
                }
            }
        });
        (child, receiver)
    }

    fn allocation_allowed(child: &mut Child, results: &Receiver<bool>, mib: u8) -> bool {
        child.stdin.as_mut().unwrap().write_all(&[mib]).unwrap();
        results.recv_timeout(Duration::from_secs(10)).unwrap()
    }

    #[test]
    fn windows_job_enforces_process_and_tree_commit() {
        let job = WindowsWorkerJob::new(64 * MIB, 96 * MIB, 2).unwrap();
        let (mut first, first_results) = probe(&job);
        let (mut second, second_results) = probe(&job);
        assert!(!allocation_allowed(&mut first, &first_results, 72));
        assert!(allocation_allowed(&mut first, &first_results, 48));
        assert!(!allocation_allowed(&mut second, &second_results, 48));
        first.stdin.take().unwrap().write_all(&[0]).unwrap();
        assert!(first.wait().unwrap().success());
        assert!(allocation_allowed(&mut second, &second_results, 48));
        let input = second.stdin.take().unwrap();
        assert!(second.try_wait().unwrap().is_none());
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while second.try_wait().unwrap().is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(second.try_wait().unwrap().is_some());
        drop(input);
    }
}
