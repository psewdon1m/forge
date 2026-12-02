use std::{
    fs,
    io::{self, Read, Seek},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    Result, bundle, directory, manifest::lower_hex, open_regular, read_bounded, write_new,
};

const DESCRIPTOR: &str = "resources/bin/metadata-runtime.json";
const READY: &str = ".forge-runtime.json";
const MAX_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Component {
    schema_version: u32,
    version: String,
    commit_sha: String,
    bytes: u64,
    sha256: String,
}

pub(crate) fn filename(version: &str) -> String {
    format!("forge-{version}-metadata-windows-x64.zip")
}

pub(crate) fn adjacent(package: &Path, version: &str) -> Option<PathBuf> {
    let file = package.parent()?.join(filename(version));
    fs::symlink_metadata(&file).is_ok().then_some(file)
}

/// The component descriptor lives inside the signed application package.
pub fn install(slot: &Path, archive: &Path) -> Result<()> {
    directory(slot)?;
    let identity = bundle::identity(slot)?;
    let bytes = read_bounded(&slot.join(DESCRIPTOR), 4096)?;
    let component: Component = serde_json::from_slice(&bytes)?;
    if component.schema_version != 1
        || component.version != identity.version
        || component.commit_sha != identity.commit_sha
        || !lower_hex(&component.sha256, 64)
        || !(1..=MAX_BYTES).contains(&component.bytes)
    {
        return Err("Metadata runtime does not match the application release".into());
    }
    let bin = slot.join("resources").join("bin");
    directory(&bin)?;
    let parent = bin.join("metadata-tools");
    directory(&parent)?;
    let destination = parent.join("file-intelligence");
    let is_ready = || {
        directory(&destination).is_ok()
            && read_bounded(&destination.join(READY), 4096).is_ok_and(|ready| ready == bytes)
    };
    if is_ready() {
        return Ok(());
    }
    let mut file = open_regular(archive)?;
    let mut digest = Sha256::new();
    if file.metadata()?.len() != component.bytes
        || io::copy(&mut (&mut file).take(component.bytes + 1), &mut digest)? != component.bytes
        || format!("{:x}", digest.finalize()) != component.sha256
    {
        return Err("Metadata runtime archive does not match the signed size and digest".into());
    }
    file.rewind()?;
    let stage = parent.join(format!("runtime-{}", Uuid::new_v4()));
    fs::create_dir(&stage)?;
    let result = (|| {
        bundle::extract_archive(file, &stage, false)?;
        write_new(&stage.join(READY), &bytes)?;
        match fs::rename(&stage, &destination) {
            Ok(()) => Ok(()),
            Err(_) if is_ready() => Ok(()),
            Err(error) => Err(error.into()),
        }
    })();
    if stage.exists() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}
