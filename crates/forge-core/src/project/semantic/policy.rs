use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Language {
    #[default]
    Ru,
    En,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum ReportOrder {
    #[default]
    ProcessingFirst,
    ReceiptFirst,
}

impl ReportOrder {
    pub(super) fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Recipient {
    PrivateTeam,
    TrustedExternal,
    PublicUnknown,
    KnownBackgroundFacts,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum BackgroundFact {
    UniqueProcessingEvent,
    UniqueReceipt,
    KnownSourceMembership,
    UniqueRoleEvent,
    KnownLinkedRecords,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
pub(super) enum FactKind {
    #[serde(rename = "document.processing_status")]
    ProcessingStatus,
    #[serde(rename = "document.receipt_confirmation")]
    ReceiptConfirmation,
    #[serde(rename = "person.identity")]
    Identity,
    #[serde(rename = "person.gender_expression")]
    Gender,
    #[serde(rename = "person.role")]
    Role,
    #[serde(rename = "person.exact_age")]
    Age,
    #[serde(rename = "event.exact_date")]
    Date,
    #[serde(rename = "organization.unique_unit")]
    Unit,
    #[serde(rename = "network.address")]
    NetworkAddress,
    #[serde(rename = "machine.identifier")]
    MachineIdentifier,
}

impl FactKind {
    fn releasable(self) -> bool {
        matches!(self, Self::ProcessingStatus | Self::ReceiptConfirmation)
    }
}

const FORBIDDEN: [FactKind; 8] = [
    FactKind::Identity,
    FactKind::Gender,
    FactKind::Role,
    FactKind::Age,
    FactKind::Date,
    FactKind::Unit,
    FactKind::NetworkAddress,
    FactKind::MachineIdentifier,
];
const INFERENCE_CHECKS: [&str; 3] = [
    "no_gender_morphology",
    "no_person_role_inference",
    "no_unique_event_linkability",
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Purpose {
    #[serde(rename = "publish-anonymous-summary")]
    AnonymousSummary,
    #[serde(rename = "publish-general-status")]
    GeneralStatus,
    #[serde(rename = "publish-receipt-confirmation")]
    ReceiptConfirmation,
    #[serde(rename = "publish-no-event")]
    NoEvent,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Marker {
    SectionIfNeeded,
    Omit,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Placeholder {
    token: String,
    length_mode: String,
    pub scope: Marker,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::project) struct DisclosurePolicy {
    schema_version: u8,
    policy_id: String,
    audience: String,
    purpose: Purpose,
    pub(super) allowed_facts: BTreeSet<FactKind>,
    forbidden_facts: BTreeSet<FactKind>,
    derived_inference_constraints: BTreeSet<String>,
    pub(super) recipient_knowledge_model: Recipient,
    #[serde(default)]
    pub(super) known_background_facts: BTreeSet<BackgroundFact>,
    pub(super) placeholder: Placeholder,
    rewrite_mode: String,
    output_template: String,
    require_human_approval: bool,
    require_counterfactual_tests: bool,
    on_unresolved_risk: String,
    output_format: String,
    #[serde(default)]
    pub(super) output_language: Language,
    #[serde(default, skip_serializing_if = "ReportOrder::is_default")]
    pub(super) report_order: ReportOrder,
}

fn unsupported() -> Error {
    Error::Link(
        "POLICY_UNSUPPORTED",
        "Choose a supported Disclosure Policy and recipient context",
    )
}

impl Default for DisclosurePolicy {
    fn default() -> Self {
        Self {
            schema_version: 1,
            policy_id: "release-status-anonymous-v1".into(),
            audience: "public".into(),
            purpose: Purpose::AnonymousSummary,
            allowed_facts: [FactKind::ProcessingStatus, FactKind::ReceiptConfirmation].into(),
            forbidden_facts: FORBIDDEN.into(),
            derived_inference_constraints: INFERENCE_CHECKS.map(str::to_owned).into(),
            recipient_knowledge_model: Recipient::PublicUnknown,
            known_background_facts: BTreeSet::new(),
            placeholder: Placeholder {
                token: "[DELETED]".into(),
                length_mode: "constant".into(),
                scope: Marker::Omit,
            },
            rewrite_mode: "from-allowed-facts-only".into(),
            output_template: "neutral-report-v1".into(),
            require_human_approval: true,
            require_counterfactual_tests: true,
            on_unresolved_risk: "block".into(),
            output_format: "pdf-image-only".into(),
            output_language: Language::Ru,
            report_order: ReportOrder::default(),
        }
    }
}

impl DisclosurePolicy {
    pub(in crate::project) fn from_config(config: &serde_json::Value) -> Result<Self> {
        let policy = match config.get("disclosurePolicy") {
            None => Self::default(),
            Some(raw) => serde_json::from_str(raw.as_str().ok_or_else(unsupported)?)
                .map_err(|_| unsupported())?,
        };
        let supported = Self::default();
        if policy.schema_version != supported.schema_version
            || policy.policy_id != supported.policy_id
            || !matches!(
                policy.audience.as_str(),
                "public" | "private-team" | "trusted-external"
            )
            || policy.rewrite_mode != supported.rewrite_mode
            || policy.output_template != supported.output_template
            || policy.output_format != supported.output_format
            || policy.on_unresolved_risk != supported.on_unresolved_risk
            || !policy.require_human_approval
            || !policy.require_counterfactual_tests
            || policy.placeholder.token != supported.placeholder.token
            || policy.placeholder.length_mode != supported.placeholder.length_mode
            || policy.derived_inference_constraints != supported.derived_inference_constraints
            || FORBIDDEN
                .iter()
                .any(|fact| !policy.forbidden_facts.contains(fact))
            || (policy.recipient_knowledge_model == Recipient::KnownBackgroundFacts)
                == policy.known_background_facts.is_empty()
            || policy.allowed_facts.iter().any(|&fact| {
                !fact.releasable()
                    || policy.forbidden_facts.contains(&fact)
                    || match policy.purpose {
                        Purpose::AnonymousSummary => false,
                        Purpose::GeneralStatus => fact != FactKind::ProcessingStatus,
                        Purpose::ReceiptConfirmation => fact != FactKind::ReceiptConfirmation,
                        Purpose::NoEvent => true,
                    }
            })
        {
            return Err(unsupported());
        }
        Ok(policy)
    }
}
