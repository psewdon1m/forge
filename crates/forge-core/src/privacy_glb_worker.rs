use std::{
    ffi::OsString,
    io::{self, Read},
};

pub(super) const ARGUMENT: &str = "--verify-privacy-glb";

pub(super) fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "INVALID_SCENE_VERIFIER_INPUT");
    if arguments.next().is_some() {
        return Err(invalid());
    }
    let mut input = io::stdin().lock();
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let length = u32::from_be_bytes(header) as usize;
    if !(1..=16 * 1024).contains(&length) {
        return Err(invalid());
    }
    let mut plan = vec![0; length];
    input.read_exact(&mut plan)?;
    let mut bytes = Vec::new();
    input.take(64 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
    let verdict =
        forge_core::verify_privacy_glb(&bytes, &plan, super::privacy_png_worker::check_embedded)?;
    serde_json::to_writer(io::stdout().lock(), &verdict).map_err(io::Error::other)
}
