use std::{
    io,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ForensicReport, MetadataFile, Project, SourceFile, comparison};
use crate::{
    Error,
    assets::MAX_FILE_BYTES,
    project::{
        analysis::metadata::intelligence::Status,
        privacy::source_snapshot::{SourceIdentity, SourceSnapshot},
    },
};

pub(in crate::project::analysis::metadata) const MAX_PEERS_PER_PURPOSE: usize = 24;
pub(in crate::project::analysis::metadata) const MAX_PEER_BINDINGS: usize =
    3 * MAX_PEERS_PER_PURPOSE;
const DEADLINE: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project::analysis::metadata) enum PeerPurpose {
    ExactDuplicate,
    Embedded,
    Visual,
}

impl PeerPurpose {
    pub(in crate::project::analysis::metadata) const fn file_limit(self) -> u64 {
        match self {
            Self::ExactDuplicate => MAX_FILE_BYTES,
            Self::Embedded | Self::Visual => 8 * 1024 * 1024,
        }
    }

    pub(in crate::project::analysis::metadata) const fn total_bytes(self) -> u64 {
        match self {
            Self::ExactDuplicate => 256 * 1024 * 1024,
            Self::Embedded | Self::Visual => 48 * 1024 * 1024,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::project::analysis::metadata) struct LinkabilitySource {
    pub purpose: PeerPurpose,
    pub version_id: Uuid,
    pub sha256: String,
}

pub(super) struct PeerScope<'a> {
    project: &'a Project,
    pub(super) selected: &'a SourceFile,
    peers: &'a [MetadataFile],
    pub(super) deadline: Instant,
}

impl<'a> PeerScope<'a> {
    pub(super) fn new(
        project: &'a Project,
        selected: &'a SourceFile,
        peers: &'a [MetadataFile],
    ) -> Self {
        Self::with_timeout(project, selected, peers, DEADLINE)
    }

    pub(super) fn with_timeout(
        project: &'a Project,
        selected: &'a SourceFile,
        peers: &'a [MetadataFile],
        timeout: Duration,
    ) -> Self {
        Self {
            project,
            selected,
            peers,
            deadline: Instant::now() + timeout,
        }
    }

    pub(super) fn has_embedded_peer(
        &self,
        selected_hash: Option<&str>,
        eligible: impl Fn(&MetadataFile) -> bool,
    ) -> bool {
        self.peers.iter().any(|candidate| {
            candidate.asset.version_id() != self.selected.version_id()
                && eligible(candidate)
                && selected_hash != comparison::hash(&candidate.asset)
        })
    }

    pub(super) fn scan(
        &self,
        purpose: PeerPurpose,
        report: &mut ForensicReport,
        eligible: impl Fn(&MetadataFile) -> bool,
        mut inspect: impl FnMut(&mut ForensicReport, &MetadataFile, &[u8], &SourceIdentity),
    ) -> Status {
        let selected_version = self.selected.version_id();
        let selected_hash = report.file_sha256.clone();
        let mut attempted = 0;
        let mut remaining = purpose.total_bytes();
        let mut status = Status::Complete;
        for peer in self.peers.iter().filter(|candidate| {
            candidate.asset.version_id() != selected_version
                && eligible(candidate)
                && (purpose == PeerPurpose::ExactDuplicate
                    || selected_hash.as_deref() != comparison::hash(&candidate.asset))
        }) {
            if attempted == MAX_PEERS_PER_PURPOSE || Instant::now() >= self.deadline {
                return Status::Limit;
            }
            let size = peer.asset.bytes();
            if size > remaining || size > purpose.file_limit() {
                status = Status::Limit;
                continue;
            }
            attempted += 1;
            remaining -= size;
            let mut source = peer.asset.clone();
            let mut bytes = Vec::new();
            let mut sink = io::sink();
            let mut output: &mut dyn io::Write = if purpose == PeerPurpose::ExactDuplicate {
                &mut sink
            } else {
                &mut bytes
            };
            let result = SourceSnapshot::copy(
                self.project,
                &mut source,
                &mut output,
                purpose.file_limit(),
                || {
                    if Instant::now() < self.deadline {
                        Ok(())
                    } else {
                        Err(Error::Limit)
                    }
                },
            );
            match result {
                Ok(identity) => {
                    if purpose == PeerPurpose::ExactDuplicate
                        || selected_hash.as_deref() != Some(identity.sha256.as_str())
                    {
                        inspect(report, peer, &bytes, &identity);
                    }
                    report.linkability_sources.push(LinkabilitySource {
                        purpose,
                        version_id: identity.version_id,
                        sha256: identity.sha256,
                    });
                }
                Err(Error::Limit) => status = Status::Limit,
                Err(_) if status == Status::Complete => status = Status::Partial,
                Err(_) => {}
            }
        }
        status
    }
}
