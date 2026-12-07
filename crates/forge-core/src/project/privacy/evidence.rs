use serde::{Deserialize, Serialize};
use serde_json::Value;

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

pub(in crate::project) fn exclude_host_observations(report: &mut Value) {
    let Some(observations) = report
        .pointer_mut("/structure/observations")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    observations.retain(|observation| {
        let evidence = observation.get("evidence");
        let class = evidence
            .and_then(|item| item.get("sourceClass"))
            .and_then(Value::as_str);
        let analyzer = evidence
            .and_then(|item| item.get("analyzer"))
            .and_then(Value::as_str);
        // Reports saved before evidence was typed identified this source by analyzer.
        class != Some("host_observation") && analyzer != Some("Windows filesystem")
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn projection_removes_typed_and_legacy_host_facts_without_removing_source_evidence() {
        let embedded = json!({
            "value": "A document fact",
            "evidence": {"sourceClass": "source_bytes", "analyzer": "ExifTool"}
        });
        let mut report = json!({"structure": {"observations": [
            {"value": "private-identity", "evidence": {"sourceClass": "host_observation"}},
            {"value": "legacy-private-identity", "evidence": {"analyzer": "Windows filesystem"}},
            embedded,
        ]}});
        exclude_host_observations(&mut report);
        assert_eq!(report["structure"]["observations"], json!([embedded]));
    }
}
