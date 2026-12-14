use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation;

use super::{
    assertion::{self, Context, Provenance},
    counterfactual::{self, Variant},
    links::Observations,
    policy::{DisclosurePolicy, FactKind, Language, Marker, ReportOrder},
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assertion: Option<Provenance>,
    #[serde(skip)]
    pub record: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual: Option<super::visual::Location>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<TableLocation>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TableLocation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<usize>,
    pub row: usize,
    pub column: usize,
}

#[derive(Clone, Default)]
pub(super) struct Inventory {
    pub evidence: Vec<Evidence>,
    pub links: Observations,
    pub unresolved: BTreeSet<FactKind>,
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
    let mut syntax = Context::default();
    let mut nonassertive_section = false;
    for (line, original) in text.lines().enumerate() {
        if page_starts.contains(&line) || line - record >= 16 {
            record = line;
            syntax = Context::default();
        }
        if original.trim().is_empty() || guarded_context(original, &mut quote, &mut fence) {
            record = line + 1;
            syntax = Context::default();
            continue;
        }
        if let Some(nonassertive) = assertion::section(original) {
            nonassertive_section = nonassertive;
            record = line + 1;
            syntax = Context::default();
            continue;
        }
        if nonassertive_section {
            continue;
        }
        report.links.observe_text(record, line + 1, original)?;
        for sentence in original
            .split_inclusive(['.', '!', '?', '\u{2026}'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let lower = sentence.to_lowercase();
            let collapsed = lower.replace("подтвердил(а)", "подтвердил");
            let words = collapsed.unicode_words().collect::<Vec<_>>();
            report
                .links
                .observe_role(record, line + 1, sentence, &words)?;
            if let Some(statement) = syntax.assertion(sentence, line + 1) {
                if let Some(actor) = statement.actor {
                    report
                        .links
                        .observe_actor(record, actor.line, &actor.name)?;
                }
                report.evidence.push(Evidence {
                    line: line + 1,
                    excerpt: excerpt(sentence),
                    fact: statement.fact,
                    assertion: Some(statement.provenance),
                    record,
                    visual: None,
                    table: None,
                });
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
            assertion: None,
            record: 0,
            visual: None,
            table: None,
        });
    }
    if let Some(value) = input.receipt_confirmed {
        report.evidence.push(Evidence {
            line: 0,
            excerpt: "receiptConfirmed".into(),
            fact: Fact::Receipt(value),
            assertion: None,
            record: 0,
            visual: None,
            table: None,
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
    #[serde(default, skip_serializing_if = "ReportOrder::is_default")]
    report_order: ReportOrder,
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
        let processing = self.processing.map(|status| {
            processing[match status {
                ProcessingStatus::Complete => 0,
                ProcessingStatus::Pending => 1,
                ProcessingStatus::Declined => 2,
            }]
        });
        let mut claims = [processing, self.receipt_confirmed.then_some(receipt)];
        if self.report_order == ReportOrder::ReceiptFirst {
            claims.reverse();
        }
        lines.extend(claims.into_iter().flatten());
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
        report_order: if graph.receipt_confirmed && graph.processing.is_some() {
            policy.report_order
        } else {
            ReportOrder::default()
        },
    }
}

fn project<'a>(
    inventories: impl IntoIterator<Item = &'a Inventory>,
    policy: &DisclosurePolicy,
) -> Result<AllowedFactGraph> {
    let mut output = AllowedFactGraph::default();
    let mut kinds = BTreeSet::new();
    for item in inventories {
        if !item.unresolved.is_disjoint(&policy.allowed_facts) {
            return Err(unsupported_claim());
        }
        kinds.extend(
            item.evidence
                .iter()
                .map(|ev| ev.fact)
                .filter(|fact| policy.allowed_facts.contains(&fact.disclosure_kind())),
        );
    }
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
