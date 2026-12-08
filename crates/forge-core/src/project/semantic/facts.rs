use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation;

use super::policy::{BackgroundFact, DisclosurePolicy, FactKind, Language, Marker};
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum ProcessingStatus {
    Complete,
    Pending,
    Declined,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "kebab-case")]
pub(super) enum Fact {
    Processing(ProcessingStatus),
    ProcessingNegated(ProcessingStatus),
    Receipt(bool),
}

impl Fact {
    pub(super) fn disclosure_kind(self) -> FactKind {
        match self {
            Self::Processing(_) | Self::ProcessingNegated(_) => FactKind::ProcessingStatus,
            Self::Receipt(_) => FactKind::ReceiptConfirmation,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Evidence {
    pub line: usize,
    pub excerpt: String,
    pub fact: Fact,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual: Option<super::visual::Location>,
}

#[derive(Clone, Default)]
pub(super) struct Inventory {
    pub evidence: Vec<Evidence>,
    pub markers: BTreeSet<String>,
    pub has_rare_role: bool,
}

pub(super) fn language_unsupported() -> Error {
    Error::Link(
        "UNSUPPORTED_LANGUAGE_FOR_VERIFIED_SEMANTIC_RELEASE",
        "The source includes writing outside the supported Russian and English text profile",
    )
}

pub(super) fn unsupported_claim() -> Error {
    Error::Link(
        "UNSUPPORTED_CLAIM",
        "The allowed statement is missing, ambiguous or contradicted in the connected sources",
    )
}

fn supported_script(ch: char) -> bool {
    !ch.is_alphabetic()
        || ch.is_ascii()
        || matches!(ch, '\u{00c0}'..='\u{024f}' | '\u{0400}'..='\u{052f}')
}

pub(super) fn inventory(text: &str) -> Result<Inventory> {
    if !text.chars().all(supported_script) {
        return Err(language_unsupported());
    }
    let mut report = Inventory::default();
    let mut quote = None;
    let mut fence = None;
    for (line, original) in text.lines().enumerate() {
        for token in original.split_whitespace() {
            let token = token
                .trim_matches(|ch: char| {
                    !ch.is_alphanumeric() && !matches!(ch, '@' | '.' | '_' | '-')
                })
                .trim_end_matches('.');
            if token.len() < 256
                && token
                    .split_once('@')
                    .is_some_and(|(local, host)| !local.is_empty() && host.contains('.'))
            {
                report.markers.insert(token.to_lowercase());
            }
        }
        if guarded_context(original, &mut quote, &mut fence) {
            continue;
        }
        for sentence in original
            .split_inclusive(['.', '!', '?', ';', '\u{2026}'])
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.ends_with('?'))
        {
            let lower = sentence.to_lowercase();
            let collapsed = lower.replace("подтвердил(а)", "подтвердил");
            let words = collapsed.unicode_words().collect::<Vec<_>>();
            report.has_rare_role |= words
                .iter()
                .any(|word| matches!(*word, "единственный" | "единственная" | "sole" | "only"))
                && words.iter().any(|word| {
                    matches!(
                        *word,
                        "сотрудник"
                            | "сотрудница"
                            | "руководитель"
                            | "director"
                            | "employee"
                            | "officer"
                    )
                });
            let evidence = asserted_facts(&words, sentence);
            if !evidence.is_empty() {
                report
                    .evidence
                    .extend(evidence.into_iter().map(|fact| Evidence {
                        line: line + 1,
                        excerpt: excerpt(sentence),
                        fact,
                        visual: None,
                    }));
                if report.evidence.len() > 128 {
                    return Err(Error::Limit);
                }
            }
        }
    }
    Ok(report)
}

fn guarded_context(line: &str, quote: &mut Option<char>, fence: &mut Option<&'static str>) -> bool {
    if let Some(marker) = ["```", "~~~"]
        .into_iter()
        .find(|marker| line.trim_start().starts_with(marker))
    {
        if fence.is_none() {
            *fence = Some(marker);
        } else if *fence == Some(marker) {
            *fence = None;
        }
        return true;
    }
    if fence.is_some() {
        return true;
    }
    let mut guarded = quote.is_some();
    for character in line.chars() {
        if let Some(end) = *quote {
            if character == end {
                *quote = None;
            }
        } else if let Some(end) = match character {
            '«' => Some('»'),
            '“' => Some('”'),
            '‘' => Some('’'),
            '"' | '`' => Some(character),
            _ => None,
        } {
            guarded = true;
            *quote = Some(end);
        }
    }
    guarded
}

fn excerpt(value: &str) -> String {
    value
        .chars()
        .filter(|&ch| !ch.is_control())
        .take(200)
        .collect()
}

fn occurs(words: &[&str], pattern: &[&str]) -> bool {
    words.windows(pattern.len()).any(|window| window == pattern)
}

fn asserted_facts(words: &[&str], original: &str) -> Vec<Fact> {
    if original.contains(['"', '«', '»', '“', '”', '`'])
        || words.iter().any(|word| {
            matches!(
                *word,
                "if" | "whether"
                    | "might"
                    | "could"
                    | "may"
                    | "hypothetical"
                    | "example"
                    | "claimed"
                    | "allegedly"
                    | "reported"
                    | "expected"
                    | "draft"
                    | "если"
                    | "предположим"
                    | "возможно"
                    | "пример"
                    | "заявил"
                    | "якобы"
                    | "ожидается"
                    | "планируется"
                    | "проверить"
                    | "уточнить"
                    | "цитата"
            )
        })
    {
        return Vec::new();
    }
    let positive_words = words
        .iter()
        .copied()
        .filter(|word| {
            !matches!(
                *word,
                "не" | "нет" | "not" | "no" | "never" | "without" | "без"
            )
        })
        .collect::<Vec<_>>();
    let negated = positive_words.len() != words.len();
    let mut facts = Vec::new();
    let receipt = [
        &["подтвердил", "получение"][..],
        &["подтвердила", "получение"],
        &["подтвердили", "получение"],
        &["получение", "документа", "подтверждено"],
        &["получение", "подтверждено"],
        &["confirmed", "receipt"],
        &["receipt", "was", "confirmed"],
        &["receipt", "is", "confirmed"],
        &["receipt", "confirmed"],
        &["получение", "не", "подтверждено"],
        &["receipt", "was", "not", "confirmed"],
    ]
    .iter()
    .any(|phrase| occurs(words, phrase));
    if receipt {
        facts.push(Fact::Receipt(!negated));
    }
    for (status, phrases) in [
        (
            ProcessingStatus::Complete,
            [
                &["обработка", "документа", "завершена"][..],
                &["обработка", "завершена"],
                &["processing", "is", "complete"],
                &["processing", "was", "completed"],
            ],
        ),
        (
            ProcessingStatus::Pending,
            [
                &["обработка", "документа", "продолжается"][..],
                &["обработка", "продолжается"],
                &["processing", "is", "pending"],
                &["processing", "is", "in", "progress"],
            ],
        ),
        (
            ProcessingStatus::Declined,
            [
                &["обработка", "документа", "отклонена"][..],
                &["обработка", "отклонена"],
                &["processing", "was", "declined"],
                &["processing", "was", "rejected"],
            ],
        ),
    ] {
        if phrases.iter().any(|phrase| occurs(&positive_words, phrase)) {
            facts.push(if negated {
                Fact::ProcessingNegated(status)
            } else {
                Fact::Processing(status)
            });
        }
    }
    facts
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct StructuredFacts {
    processing_status: Option<ProcessingStatus>,
    receipt_confirmed: Option<bool>,
}

pub(super) fn structured(text: &str) -> Result<Inventory> {
    if !text.chars().all(supported_script) {
        return Err(language_unsupported());
    }
    if !text.trim_start().starts_with('{') {
        return Err(unsupported_claim());
    }
    let input: StructuredFacts = serde_json::from_str(text).map_err(|_| unsupported_claim())?;
    let mut report = Inventory::default();
    if let Some(value) = input.processing_status {
        report.evidence.push(Evidence {
            line: 0,
            excerpt: "processingStatus".into(),
            fact: Fact::Processing(value),
            visual: None,
        });
    }
    if let Some(value) = input.receipt_confirmed {
        report.evidence.push(Evidence {
            line: 0,
            excerpt: "receiptConfirmed".into(),
            fact: Fact::Receipt(value),
            visual: None,
        });
    }
    Ok(report)
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NeutralDocument {
    language: Language,
    processing: Option<ProcessingStatus>,
    receipt_confirmed: bool,
    removed_section: bool,
}

#[derive(Default)]
struct AllowedFactGraph {
    processing: Option<ProcessingStatus>,
    receipt_confirmed: bool,
}

fn reconstruct(graph: AllowedFactGraph, policy: &DisclosurePolicy) -> NeutralDocument {
    NeutralDocument {
        language: policy.output_language,
        processing: graph.processing,
        receipt_confirmed: graph.receipt_confirmed,
        removed_section: policy.placeholder.scope == Marker::SectionIfNeeded,
    }
}

fn project(inventories: &[Inventory], policy: &DisclosurePolicy) -> Result<AllowedFactGraph> {
    let mut output = AllowedFactGraph::default();
    let kinds = inventories
        .iter()
        .flat_map(|item| item.evidence.iter())
        .map(|ev| ev.fact)
        .filter(|fact| policy.allowed_facts.contains(&fact.disclosure_kind()))
        .collect::<BTreeSet<_>>();
    if kinds.is_empty() && !policy.allowed_facts.is_empty() {
        return Err(unsupported_claim());
    }
    for fact in &kinds {
        match *fact {
            Fact::Processing(value) => {
                if output.processing.replace(value).is_some() {
                    return Err(unsupported_claim());
                }
                if kinds.contains(&Fact::ProcessingNegated(value)) {
                    return Err(unsupported_claim());
                }
            }
            Fact::ProcessingNegated(_) => {}
            Fact::Receipt(true) if !kinds.contains(&Fact::Receipt(false)) => {
                output.receipt_confirmed = true
            }
            Fact::Receipt(_) => return Err(unsupported_claim()),
        }
    }
    if output.processing.is_none() && !output.receipt_confirmed && !policy.allowed_facts.is_empty()
    {
        return Err(unsupported_claim());
    }
    Ok(output)
}

pub(super) fn neutral_document(
    inventories: &[Inventory],
    policy: &DisclosurePolicy,
) -> Result<NeutralDocument> {
    let graph = project(inventories, policy)?;
    if policy
        .known_background_facts
        .contains(&BackgroundFact::KnownSourceMembership)
        || graph.processing.is_some()
            && policy
                .known_background_facts
                .contains(&BackgroundFact::UniqueProcessingEvent)
        || graph.receipt_confirmed
            && policy
                .known_background_facts
                .contains(&BackgroundFact::UniqueReceipt)
    {
        return Err(Error::Link(
            "SEMANTIC_LINKABILITY",
            "The supplied recipient context can link the report to the source",
        ));
    }
    let document = reconstruct(graph, policy);
    let mut variants = inventories.to_vec();
    for (index, inventory) in variants.iter_mut().enumerate() {
        inventory.markers = [format!("changed-{index}-identity@fixture.invalid")].into();
        inventory.has_rare_role = !inventory.has_rare_role;
        for evidence in &mut inventory.evidence {
            evidence.excerpt = "Changed actor, gender, role, date, source wording and length"
                .repeat(index % 7 + 1);
            evidence.line += 17;
        }
    }
    if reconstruct(project(&variants, policy)?, policy) != document {
        return Err(Error::Link(
            "COUNTERFACTUAL_LEAK",
            "The public document depends on protected attributes",
        ));
    }
    Ok(document)
}

pub(super) fn linked_documents(inventories: &[Inventory]) -> usize {
    let mut occurrences = BTreeMap::new();
    for inventory in inventories {
        for marker in &inventory.markers {
            *occurrences.entry(marker).or_insert(0) += 1;
        }
    }
    occurrences.values().filter(|&&count| count > 1).count()
}
