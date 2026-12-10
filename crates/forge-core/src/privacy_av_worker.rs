use std::{
    ffi::OsString,
    io::{self, Read},
    path::PathBuf,
};

pub(super) const ARGUMENT: &str = "--verify-privacy-av";

pub(super) fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "INVALID_AV_VERIFIER_INPUT");
    let ffmpeg = arguments.next().map(PathBuf::from);
    if arguments.next().is_some() {
        return Err(invalid());
    }
    let mut input = io::stdin().lock();
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header) as usize;
    if !(1..=8192).contains(&len) {
        return Err(invalid());
    }
    let mut plan = vec![0; len];
    input.read_exact(&mut plan)?;
    let mut bytes = Vec::new();
    input.take(128 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
    let verdict = forge_core::verify_privacy_av(&bytes, &plan, ffmpeg.as_deref())?;
    serde_json::to_writer(io::stdout().lock(), &verdict).map_err(io::Error::other)
}
