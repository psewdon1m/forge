use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::project) enum EvidenceSourceClass {
    SourceBytes,
    SourceDerived,
    HostObservation,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::project) enum EvidenceCertainty {
    Observed,
    Computed,
    Recorded,
    Verified,
    Hypothesis,
}
