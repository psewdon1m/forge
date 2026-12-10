use std::io::Write;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::super::{Error, Project, Result, sources::SourceFile};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::project) struct SourceIdentity {
    pub version_id: Uuid,
    pub sha256: String,
}

pub(in crate::project) struct SourceSnapshot {
    bytes: Vec<u8>,
    identity: SourceIdentity,
}

impl SourceSnapshot {
    pub(in crate::project) fn read(
        project: &Project,
        source: &mut SourceFile,
        limit: u64,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<Self> {
        let mut bytes = Vec::new();
        let identity = Self::copy(project, source, &mut bytes, limit, checkpoint)?;
        Ok(Self { bytes, identity })
    }

    pub(in crate::project) fn copy(
        project: &Project,
        source: &mut SourceFile,
        output: &mut impl Write,
        limit: u64,
        checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<SourceIdentity> {
        let version_id = source.version_id();
        let expected = known_digest(source).map(str::to_owned);
        // Managed and generated assets check their advertised hash during the copy.
        // Directory reads verify filesystem identity and record the observed content hash.
        source.verify(project, output, limit, checkpoint)?;
        let actual = known_digest(source).ok_or(Error::AssetIntegrity)?;
        if expected.as_deref().is_some_and(|known| known != actual) {
            return Err(Error::AssetIntegrity);
        }
        Ok(SourceIdentity {
            version_id,
            sha256: actual.into(),
        })
    }

    pub(in crate::project) fn into_parts(self) -> (Vec<u8>, SourceIdentity) {
        (self.bytes, self.identity)
    }
}

fn known_digest(source: &SourceFile) -> Option<&str> {
    match source {
        SourceFile::Managed(asset) => Some(&asset.sha256),
        SourceFile::Directory(file) => file.sha256.as_deref(),
    }
}
