use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use super::{
    facts::{Fact, Inventory, TableLocation},
    policy::{BackgroundFact, DisclosurePolicy, FactKind},
    visual::{Location, MIN_CONFIDENCE},
};
use crate::{Error, Result};

pub(super) const PROFILE: &str = "semantic-linkability-v2";
const MAX_MENTIONS: usize = 256;
const MAX_FINDINGS: usize = 128;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Kind {
    Contact,
    Person,
    CompetingActors,
    PersonnelId,
    EventReference,
    Unit,
    Role,
    Date,
    Age,
    UniqueRole,
    RoleAndUnit,
    RoleUnitAndAge,
    UnitAndDate,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Anchor {
    line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    field: Option<&'static str>,
    excerpt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    visual: Option<Location>,
    #[serde(skip_serializing_if = "Option::is_none")]
    table: Option<TableLocation>,
}

#[derive(Clone)]
struct Mention {
    kind: Kind,
    value: String,
    anchor: Anchor,
}

impl Mention {
    fn reliable(&self) -> bool {
        self.anchor
            .visual
            .as_ref()
            .is_none_or(|location| location.confidence >= MIN_CONFIDENCE)
    }
}

#[derive(Clone, Default)]
pub(super) struct Observations {
    records: BTreeMap<usize, Vec<Mention>>,
    count: usize,
}

fn labeled(field: &str) -> Option<Kind> {
    Some(match field {
        "email" | "e-mail" | "contact" | "почта" | "электронная почта" => {
            Kind::Contact
        }
        "name" | "person" | "privatename" | "fullname" | "фио" | "имя" => Kind::Person,
        "employee id" | "personnel id" | "employeeid" | "personnelid" | "табельный номер" => {
            Kind::PersonnelId
        }
        "case id"
        | "reference id"
        | "event id"
        | "caseid"
        | "referenceid"
        | "eventid"
        | "номер дела"
        | "идентификатор события"
        | "номер заявки" => Kind::EventReference,
        "unit" | "department" | "organizationalunit" | "подразделение" | "отдел" => {
            Kind::Unit
        }
        "role" | "job title" | "jobtitle" | "должность" | "роль" => Kind::Role,
        "event date" | "eventdate" | "дата события" => Kind::Date,
        "age" | "exactage" | "возраст" => Kind::Age,
        _ => return None,
    })
}

fn contact(value: &str) -> bool {
    let Some((user, host)) = value.split_once('@') else {
        return false;
    };
    let Some((domain, tld)) = host.rsplit_once('.') else {
        return false;
    };
    !user.is_empty()
        && !domain.is_empty()
        && tld.len() >= 2
        && user
            .chars()
            .all(|ch| ch.is_alphanumeric() || "._%+-".contains(ch))
        && domain
            .chars()
            .all(|ch| ch.is_alphanumeric() || ".-".contains(ch))
        && tld.chars().all(char::is_alphabetic)
}

fn normalized(kind: Kind, value: &str) -> Option<String> {
    if value.len() > 240 || value.chars().any(|ch| ch.is_control() && ch != '\t') {
        return None;
    }
    let plain = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if plain.is_empty() {
        return None;
    }
    match kind {
        Kind::Contact => contact(&plain).then(|| {
            let (user, host) = plain.split_once('@').expect("validated contact");
            format!("{user}@{}", host.to_lowercase())
        }),
        // Preserve case for identifiers. The profile cannot determine their issuer or case rules.
        Kind::PersonnelId | Kind::EventReference => (plain.chars().count() >= 3
            && plain
                .chars()
                .all(|ch| ch.is_alphanumeric() || "._-/".contains(ch)))
        .then_some(plain),
        Kind::Date => {
            let mut parts = plain.split('-');
            let (year, month, day) = (parts.next()?, parts.next()?, parts.next()?);
            (parts.next().is_none()
                && year.len() == 4
                && month.len() == 2
                && day.len() == 2
                && year.parse::<u16>().is_ok()
                && month.parse::<u8>().is_ok_and(|n| (1..=12).contains(&n))
                && day.parse::<u8>().is_ok_and(|n| (1..=31).contains(&n)))
            .then_some(plain)
        }
        Kind::Age => plain
            .parse::<u8>()
            .ok()
            .filter(|age| *age <= 125)
            .map(|age| age.to_string()),
        _ => Some(plain.to_lowercase()),
    }
}

impl Observations {
    fn insert(&mut self, record: usize, kind: Kind, value: String, anchor: Anchor) -> Result<()> {
        let mentions = self.records.entry(record).or_default();
        if mentions
            .iter()
            .any(|item| item.kind == kind && item.value == value)
        {
            return Ok(());
        }
        self.count += 1;
        if self.count > MAX_MENTIONS {
            return Err(Error::Link(
                "SEMANTIC_LINK_INVENTORY_LIMIT",
                "The source exceeds the private relationship inventory limit",
            ));
        }
        mentions.push(Mention {
            kind,
            value,
            anchor,
        });
        Ok(())
    }

    pub(super) fn observe_text(&mut self, record: usize, line: usize, text: &str) -> Result<()> {
        let text = text.trim();
        let anchor = || Anchor {
            line,
            field: None,
            excerpt: excerpt(text),
            visual: None,
            table: None,
        };
        if let Some((field, value)) = text.split_once(':')
            && let Some(kind) = labeled(&field.trim().to_lowercase())
            && let Some(value) = normalized(kind, value.trim())
        {
            self.insert(record, kind, value, anchor())?;
        }
        self.observe_contacts(record, text, anchor)
    }

    fn observe_contacts(
        &mut self,
        record: usize,
        text: &str,
        anchor: impl Fn() -> Anchor,
    ) -> Result<()> {
        for token in text.split_whitespace().filter(|token| token.contains('@')) {
            let token = token.trim_matches(|ch: char| !ch.is_alphanumeric() && !"_+-".contains(ch));
            if let Some(value) = normalized(Kind::Contact, token) {
                self.insert(record, Kind::Contact, value, anchor())?;
            }
        }
        Ok(())
    }

    pub(super) fn observe_cell(
        &mut self,
        record: usize,
        location: TableLocation,
        header: &str,
        text: &str,
    ) -> Result<()> {
        let anchor = || Anchor {
            line: location.row,
            field: None,
            excerpt: excerpt(text),
            visual: None,
            table: Some(location),
        };
        let kind = match header {
            "name" | "имя" => None,
            "full name" | "person name" | "employee name" => Some(Kind::Person),
            _ => labeled(header),
        };
        if let Some(kind) = kind
            && let Some(value) = normalized(kind, text)
        {
            self.insert(record, kind, value, anchor())?;
        }
        self.observe_contacts(record, text, anchor)
    }

    pub(super) fn observe_actor(&mut self, record: usize, line: usize, name: &str) -> Result<()> {
        if let Some(value) = normalized(Kind::Person, name) {
            self.insert(
                record,
                Kind::Person,
                value,
                Anchor {
                    line,
                    field: None,
                    excerpt: excerpt(name),
                    visual: None,
                    table: None,
                },
            )?;
        }
        Ok(())
    }

    pub(super) fn observe_role(
        &mut self,
        record: usize,
        line: usize,
        sentence: &str,
        words: &[&str],
    ) -> Result<()> {
        let role = words.windows(2).find_map(|pair| match pair {
            [
                "единственный" | "единственная" | "sole" | "only",
                name @ ("сотрудник"
                | "сотрудница"
                | "руководитель"
                | "инженер"
                | "director"
                | "employee"
                | "officer"
                | "engineer"),
            ] => Some(*name),
            _ => None,
        });
        if let Some(role) = role
            && !words
                .iter()
                .any(|word| matches!(*word, "не" | "not" | "isn't" | "wasn't"))
        {
            self.insert(
                record,
                Kind::UniqueRole,
                role.to_owned(),
                Anchor {
                    line,
                    field: None,
                    excerpt: excerpt(sentence),
                    visual: None,
                    table: None,
                },
            )?;
        }
        Ok(())
    }

    pub(super) fn observe_structured(
        &mut self,
        attributes: &BTreeMap<String, serde_json::Value>,
    ) -> Result<()> {
        for (name, field) in [
            ("email", "email"),
            ("privateName", "privateName"),
            ("fullName", "fullName"),
            ("employeeId", "employeeId"),
            ("personnelId", "personnelId"),
            ("caseId", "caseId"),
            ("referenceId", "referenceId"),
            ("eventId", "eventId"),
            ("unit", "unit"),
            ("department", "department"),
            ("organizationalUnit", "organizationalUnit"),
            ("role", "role"),
            ("jobTitle", "jobTitle"),
            ("eventDate", "eventDate"),
            ("age", "age"),
            ("exactAge", "exactAge"),
        ] {
            let Some(kind) = labeled(&name.to_lowercase()) else {
                continue;
            };
            let Some(value) = attributes.get(name) else {
                continue;
            };
            let display = match value {
                serde_json::Value::String(value) => value.clone(),
                serde_json::Value::Number(number) if kind == Kind::Age => number.to_string(),
                _ => continue,
            };
            if let Some(value) = normalized(kind, &display) {
                self.insert(
                    0,
                    kind,
                    value,
                    Anchor {
                        line: 0,
                        field: Some(field),
                        excerpt: excerpt(&display),
                        visual: None,
                        table: None,
                    },
                )?;
            }
        }
        Ok(())
    }

    pub(super) fn locate(&mut self, locations: &[(usize, Location)]) {
        for mention in self.records.values_mut().flatten() {
            let (line, location) = &locations[mention.anchor.line - 1];
            mention.anchor.line = *line;
            mention.anchor.visual = Some(location.clone());
        }
    }
}

fn excerpt(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(180)
        .collect()
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct Record {
    source: usize,
    number: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EvidenceGroup {
    source: usize,
    anchors: Vec<Anchor>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Finding {
    kind: Kind,
    relation: &'static str,
    evidence: Vec<EvidenceGroup>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Component {
    sources: BTreeSet<usize>,
    related_facts: BTreeSet<FactKind>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Audit {
    findings: Vec<Finding>,
    components: Vec<Component>,
    pub(super) link_count: usize,
    pub(super) unique_roles: usize,
    omitted_findings: usize,
    pub(super) uncertain_visual_clues: usize,
    pub(super) ambiguous_actor_records: usize,
    pub(super) block_reason: Option<&'static str>,
}

type CandidateGroups = BTreeMap<(Kind, Vec<String>), BTreeMap<Record, Vec<Anchor>>>;

fn add_candidates(
    groups: &mut CandidateGroups,
    record: Record,
    mentions: &[Mention],
    competing_names: bool,
) {
    for mention in mentions.iter().filter(|mention| mention.reliable()) {
        if matches!(
            mention.kind,
            Kind::Contact | Kind::PersonnelId | Kind::EventReference
        ) || (mention.kind == Kind::Person && !competing_names)
        {
            groups
                .entry((mention.kind, vec![mention.value.clone()]))
                .or_default()
                .insert(record, vec![mention.anchor.clone()]);
        }
    }
    for (kind, clues) in [
        (Kind::RoleAndUnit, &[Kind::Role, Kind::Unit][..]),
        (Kind::RoleUnitAndAge, &[Kind::Role, Kind::Unit, Kind::Age]),
        (Kind::UnitAndDate, &[Kind::Unit, Kind::Date]),
    ] {
        let matching = clues
            .iter()
            .map(|kind| {
                let mut candidates = mentions.iter().filter(|item| item.kind == *kind);
                let unique = candidates.next()?;
                (unique.reliable() && candidates.next().is_none()).then_some(unique)
            })
            .collect::<Option<Vec<_>>>();
        if let Some(matching) = matching {
            groups
                .entry((
                    kind,
                    matching.iter().map(|item| item.value.clone()).collect(),
                ))
                .or_default()
                .insert(
                    record,
                    matching.iter().map(|item| item.anchor.clone()).collect(),
                );
        }
    }
}

fn related_facts(
    records: &BTreeSet<Record>,
    supported: &BTreeMap<Record, BTreeSet<FactKind>>,
) -> BTreeSet<FactKind> {
    records
        .iter()
        .filter_map(|record| supported.get(record))
        .flatten()
        .copied()
        .collect()
}

impl Audit {
    fn add_finding(&mut self, finding: Finding) {
        if self.findings.len() < MAX_FINDINGS {
            self.findings.push(finding);
        } else {
            self.omitted_findings += 1;
        }
    }

    pub(super) fn build(
        inputs: &[(usize, Inventory)],
        policy: &DisclosurePolicy,
        emitted: &BTreeSet<Fact>,
    ) -> Self {
        let mut audit = Self::default();
        let mut candidates = CandidateGroups::new();
        let mut supported = BTreeMap::<Record, BTreeSet<FactKind>>::new();
        let mut rare_records = BTreeSet::new();
        let mut ambiguous_records = BTreeSet::new();
        for (source, inventory) in inputs {
            for fact in &inventory.evidence {
                if emitted.contains(&fact.fact) {
                    supported
                        .entry(Record {
                            source: *source,
                            number: fact.record,
                        })
                        .or_default()
                        .insert(fact.fact.disclosure_kind());
                }
            }
            for (&number, mentions) in &inventory.links.records {
                let record = Record {
                    source: *source,
                    number,
                };
                audit.uncertain_visual_clues += mentions
                    .iter()
                    .filter(|mention| !mention.reliable())
                    .count();
                let competing_names = mentions
                    .iter()
                    .filter(|item| item.kind == Kind::Person)
                    .count()
                    > 1;
                if competing_names {
                    ambiguous_records.insert(record);
                    audit.add_finding(Finding {
                        kind: Kind::CompetingActors,
                        relation: "ambiguous",
                        evidence: vec![EvidenceGroup {
                            source: *source,
                            anchors: mentions
                                .iter()
                                .filter(|item| item.kind == Kind::Person)
                                .map(|item| item.anchor.clone())
                                .collect(),
                        }],
                    });
                }
                add_candidates(&mut candidates, record, mentions, competing_names);
                for mention in mentions.iter().filter(|item| item.kind == Kind::UniqueRole) {
                    if mention.reliable() {
                        audit.unique_roles += 1;
                        rare_records.insert(record);
                    }
                    audit.add_finding(Finding {
                        kind: Kind::UniqueRole,
                        relation: if mention.reliable() {
                            "observed"
                        } else {
                            "hypothesis"
                        },
                        evidence: vec![EvidenceGroup {
                            source: *source,
                            anchors: vec![mention.anchor.clone()],
                        }],
                    });
                }
            }
        }
        audit.ambiguous_actor_records = ambiguous_records.len();

        let mut adjacency = BTreeMap::<Record, BTreeSet<Record>>::new();
        for ((kind, _), cluster) in candidates {
            if cluster
                .keys()
                .map(|record| record.source)
                .collect::<BTreeSet<_>>()
                .len()
                < 2
            {
                continue;
            }
            audit.link_count += 1;
            if let Some((&first, _)) = cluster.first_key_value() {
                for &member in cluster.keys().skip(1) {
                    adjacency.entry(first).or_default().insert(member);
                    adjacency.entry(member).or_default().insert(first);
                }
            }
            let relation = match kind {
                Kind::Contact | Kind::PersonnelId | Kind::EventReference => "observed-match",
                _ => "hypothesis",
            };
            audit.add_finding(Finding {
                kind,
                relation,
                evidence: cluster
                    .into_iter()
                    .map(|(record, anchors)| EvidenceGroup {
                        source: record.source,
                        anchors,
                    })
                    .collect(),
            });
        }
        while let Some((&root, _)) = adjacency.first_key_value() {
            let mut records = BTreeSet::new();
            let mut pending = vec![root];
            while let Some(record) = pending.pop() {
                if records.insert(record)
                    && let Some(neighbors) = adjacency.remove(&record)
                {
                    pending.extend(neighbors);
                }
            }
            audit.components.push(Component {
                sources: records.iter().map(|record| record.source).collect(),
                related_facts: related_facts(&records, &supported),
            });
        }

        let has = |fact| policy.known_background_facts.contains(&fact);
        audit.block_reason = if has(BackgroundFact::KnownSourceMembership) {
            Some("known-source-membership")
        } else if has(BackgroundFact::UniqueProcessingEvent)
            && emitted
                .iter()
                .any(|fact| fact.disclosure_kind() == FactKind::ProcessingStatus)
        {
            Some("unique-processing-event")
        } else if has(BackgroundFact::UniqueReceipt) && emitted.contains(&Fact::Receipt(true)) {
            Some("unique-receipt")
        } else if has(BackgroundFact::UniqueRoleEvent)
            && !related_facts(&rare_records, &supported).is_empty()
        {
            Some("unique-role-event")
        } else if has(BackgroundFact::KnownLinkedRecords)
            && (audit
                .components
                .iter()
                .any(|group| !group.related_facts.is_empty())
                || !related_facts(&ambiguous_records, &supported).is_empty())
        {
            Some("known-linked-records")
        } else {
            None
        };
        audit
    }
}
