use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation;

use super::{
    counterfactual::{self, Variant},
    links::Observations,
    policy::{DisclosurePolicy, FactKind, Language, Marker},
};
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
    #[serde(skip)]
    pub record: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual: Option<super::visual::Location>,
}

#[derive(Clone, Default)]
pub(super) struct Inventory {
    pub evidence: Vec<Evidence>,
    pub links: Observations,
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
    inventory_with_breaks(text, &BTreeSet::new())
}

pub(super) fn inventory_with_breaks(
    text: &str,
    page_starts: &BTreeSet<usize>,
) -> Result<Inventory> {
    if !text.chars().all(supported_script) {
        return Err(language_unsupported());
    }
    let mut report = Inventory::default();
    let mut quote = None;
    let mut fence = None;
    let mut record = 0;
    for (line, original) in text.lines().enumerate() {
        if page_starts.contains(&line) || line - record >= 16 {
            record = line;
        }
        if original.trim().is_empty() || guarded_context(original, &mut quote, &mut fence) {
            record = line + 1;
            continue;
        }
        report.links.observe_text(record, line + 1, original)?;
        for sentence in original
            .split_inclusive(['.', '!', '?', ';', '\u{2026}'])
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.ends_with('?'))
        {
            let lower = sentence.to_lowercase();
            let collapsed = lower.replace("подтвердил(а)", "подтвердил");
            let words = collapsed.unicode_words().collect::<Vec<_>>();
            report
                .links
                .observe_role(record, line + 1, sentence, &words)?;
            let evidence = asserted_facts(&words, sentence);
            if !evidence.is_empty() {
                report
                    .evidence
                    .extend(evidence.into_iter().map(|fact| Evidence {
                        line: line + 1,
                        excerpt: excerpt(sentence),
                        fact,
                        record,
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
    #[serde(flatten)]
    attributes: BTreeMap<String, serde_json::Value>,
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
    report.links.observe_structured(&input.attributes)?;
    if let Some(value) = input.processing_status {
        report.evidence.push(Evidence {
            line: 0,
            excerpt: "processingStatus".into(),
            fact: Fact::Processing(value),
            record: 0,
            visual: None,
        });
    }
    if let Some(value) = input.receipt_confirmed {
        report.evidence.push(Evidence {
            line: 0,
            excerpt: "receiptConfirmed".into(),
            fact: Fact::Receipt(value),
            record: 0,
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

impl NeutralDocument {
    pub(super) fn expected_text(self) -> String {
        let (heading, processing, receipt, empty) = match self.language {
            Language::Ru => (
                "Публичная сводка",
                [
                    "Обработка документа завершена.",
                    "Обработка документа продолжается.",
                    "Обработка документа отклонена.",
                ],
                "Получение документа подтверждено.",
                "Публичные сведения отсутствуют.",
            ),
            Language::En => (
                "Public summary",
                [
                    "Document processing is complete.",
                    "Document processing is in progress.",
                    "Document processing was declined.",
                ],
                "Receipt of the document was confirmed.",
                "No public details are available.",
            ),
        };
        let mut lines = vec![heading];
        if let Some(status) = self.processing {
            lines.push(
                processing[match status {
                    ProcessingStatus::Complete => 0,
                    ProcessingStatus::Pending => 1,
                    ProcessingStatus::Declined => 2,
                }],
            );
        }
        if self.receipt_confirmed {
            lines.push(receipt);
        }
        if self.removed_section {
            lines.push("[DELETED]");
        }
        if lines.len() == 1 {
            lines.push(empty);
        }
        lines.join(" ")
    }

    pub(super) fn render_variants(self) -> [Variant; 2] {
        counterfactual::CASES.map(|id| Variant { id, document: self })
    }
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

fn project<'a>(
    inventories: impl IntoIterator<Item = &'a Inventory>,
    policy: &DisclosurePolicy,
) -> Result<AllowedFactGraph> {
    let mut output = AllowedFactGraph::default();
    let kinds = inventories
        .into_iter()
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
    inventories: &[(usize, Inventory)],
    policy: &DisclosurePolicy,
) -> Result<(NeutralDocument, BTreeSet<Fact>, [Variant; 2])> {
    let graph = project(inventories.iter().map(|(_, item)| item), policy)?;
    let emitted = graph
        .processing
        .map(Fact::Processing)
        .into_iter()
        .chain(graph.receipt_confirmed.then_some(Fact::Receipt(true)))
        .collect::<BTreeSet<_>>();
    let document = reconstruct(graph, policy);
    let mut variants = document.render_variants();
    for (index, variant) in variants.iter_mut().enumerate() {
        let protected = if index == 0 {
            "ФИО: Ая\nДолжность: Инженер\nОтдел: А\nДата события: 2024-01-19\n\n".to_owned()
        } else {
            "ФИО: Петрова Александра Константиновна\nДолжность: Старший инженер отдела сложных задач\nОтдел: Архивные операции\nДата события: 2026-10-31\n\n"
                .repeat(28)
        };
        let mut synthetic = protected;
        for fact in &emitted {
            synthetic.push_str(match fact {
                Fact::Processing(ProcessingStatus::Complete) => "Обработка документа завершена.\n",
                Fact::Processing(ProcessingStatus::Pending) => {
                    "Обработка документа продолжается.\n"
                }
                Fact::Processing(ProcessingStatus::Declined) => "Обработка документа отклонена.\n",
                Fact::Receipt(true) if index == 0 => "Получатель Ая подтвердил получение.\n",
                Fact::Receipt(true) => "Получатель Петрова подтвердила получение.\n",
                _ => {
                    return Err(counterfactual::leak(
                        "The approved facts have no counterfactual representation",
                    ));
                }
            });
        }
        let failed = || {
            counterfactual::leak("A protected-attribute variant changed the neutral document model")
        };
        let inventory = inventory(&synthetic).map_err(|_| failed())?;
        variant.document =
            reconstruct(project([&inventory], policy).map_err(|_| failed())?, policy);
        if variant.document != document {
            return Err(failed());
        }
    }
    Ok((document, emitted, variants))
}
