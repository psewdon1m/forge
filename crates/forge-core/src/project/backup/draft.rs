use cap_fs_ext::DirExt;

use super::*;

impl Project {
    /// Publishes a complete standalone project while preserving its identity and history.
    pub fn publish_draft(&self, parent: &Path, title: String, base_revision: i64) -> Result<Self> {
        validate_label(&title)?;
        directory::component(&title, false).map_err(|_| {
            Error::Invalid("Use a project name that is also a valid Windows folder name")
        })?;
        check_directory(parent)?;
        let parent = fs::canonicalize(parent)?;
        if path_within(&parent, &self.canonical_root) {
            return Err(Error::Invalid("Choose a location outside the draft folder"));
        }
        let destination = parent.join(&title);
        if destination.symlink_metadata().is_ok() {
            return Err(folder_exists());
        }
        let (space, revision, _) = self.read_head()?;
        if revision != base_revision {
            return Err(Error::StaleRevision { current: revision });
        }
        let scratch = files::Scratch::create(&parent)?;
        copy_tree(&self.root, scratch.path(), 0, false)?;
        let database = scratch.path().join(".forge").join("workspace.sqlite");
        let database_name = database.to_str().ok_or(Error::Invalid(
            "The save path cannot be represented as UTF-8",
        ))?;
        self.connection
            .execute("VACUUM main INTO ?1", [database_name])?;
        {
            let mut staged = Self::open_expected(scratch.path(), Some(self.id))?;
            if space.title != title {
                staged.apply(EditRequest {
                    operation_id: Uuid::new_v4(),
                    base_revision,
                    change: Change::RenameProject { title },
                })?;
            }
        }
        files::publish(scratch.path(), &destination).map_err(|error| match error {
            Error::ExportExists => folder_exists(),
            other => other,
        })?;
        scratch.release();
        Self::open_expected(&destination, Some(self.id))
    }
}

fn folder_exists() -> Error {
    Error::Link(
        "PROJECT_FOLDER_EXISTS",
        "A folder or file with that project name already exists. Choose another name or location.",
    )
}

fn copy_tree(source: &Dir, destination: &Path, depth: usize, metadata: bool) -> Result<()> {
    if depth > 128 {
        return Err(Error::Invalid("The draft contains too many nested folders"));
    }
    for entry in source.entries()? {
        let name = entry?
            .file_name()
            .into_string()
            .map_err(|_| Error::Invalid("A draft filename cannot be represented as UTF-8"))?;
        if metadata
            && [
                "workspace.sqlite",
                "workspace.sqlite-journal",
                "workspace.sqlite-wal",
                "workspace.sqlite-shm",
                "writer.lock",
            ]
            .iter()
            .any(|excluded| name.eq_ignore_ascii_case(excluded))
        {
            continue;
        }
        let target = destination.join(&name);
        let info = source.symlink_metadata(&name)?;
        if info.is_dir() {
            let child = source.open_dir_nofollow(&name)?;
            fs::create_dir(&target)?;
            copy_tree(
                &child,
                &target,
                depth + 1,
                depth == 0 && name.eq_ignore_ascii_case(".forge"),
            )?;
        } else if info.is_file() {
            let mut file = files::open_regular(source, &name)?;
            let before = files::fingerprint(&file)?;
            let mut copy = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)?;
            if io::copy(&mut (&mut file).take(before.0.saturating_add(1)), &mut copy)? != before.0
                || files::fingerprint(&file)? != before
            {
                return Err(workspace_changed());
            }
            copy.sync_all()?;
        } else {
            return Err(Error::Invalid("The draft contains a link or special file"));
        }
    }
    Ok(())
}
