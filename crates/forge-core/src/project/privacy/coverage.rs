use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project) struct CoverageLedger {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_bytes: Option<ScopeCoverage>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project) enum CoverageStatus {
    Complete,
    Partial,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project) struct ScopeCoverage {
    pub status: CoverageStatus,
    pub total_known: Option<u64>,
    pub visited: u64,
    pub verified: u64,
}

impl ScopeCoverage {
    fn new(total_known: Option<u64>, visited: u64, verified: u64) -> Self {
        let status = match total_known {
            Some(total) if visited == total && verified == total => CoverageStatus::Complete,
            Some(_) => CoverageStatus::Partial,
            None => CoverageStatus::Unknown,
        };
        Self {
            status,
            total_known,
            visited,
            verified,
        }
    }
}

impl CoverageStatus {
    pub(in crate::project) fn label(self) -> &'static str {
        match self {
            CoverageStatus::Complete => "Complete",
            CoverageStatus::Partial => "Partial",
            CoverageStatus::Unknown => "Unknown",
        }
    }
}

impl CoverageLedger {
    pub(in crate::project) fn is_empty(&self) -> bool {
        self.source_bytes.is_none()
    }

    pub(in crate::project) fn observe_source_bytes(&mut self, total: u64, visited: u64) {
        self.source_bytes = Some(ScopeCoverage::new(Some(total), visited, 0));
    }

    pub(in crate::project) fn verify_source_bytes(&mut self, total: u64) {
        self.source_bytes = Some(ScopeCoverage::new(Some(total), total, total));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_header_read_is_not_full_file_verification() {
        let mut ledger = CoverageLedger::default();
        ledger.observe_source_bytes(12, 12);
        assert_eq!(
            ledger.source_bytes.as_ref().unwrap().status,
            CoverageStatus::Partial
        );
        ledger.verify_source_bytes(12);
        assert_eq!(
            ledger.source_bytes.as_ref().unwrap().status,
            CoverageStatus::Complete
        );
    }

    #[test]
    fn unknown_scope_cannot_be_complete() {
        assert_eq!(
            ScopeCoverage::new(None, 12, 12).status,
            CoverageStatus::Unknown
        );
    }
}
