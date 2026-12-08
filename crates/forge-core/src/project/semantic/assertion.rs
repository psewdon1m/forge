use serde::Serialize;

use super::{
    facts::{Fact, ProcessingStatus},
    policy::Language,
};

pub(super) const PROFILE: &str = "semantic-assertion-ru-en-v1";

pub(super) fn section(line: &str) -> Option<bool> {
    let plain = line.trim();
    let markdown = plain.trim_start_matches('#');
    let title = if markdown.len() != plain.len() && markdown.starts_with(' ') {
        markdown.trim()
    } else {
        plain.split_once(':')?.0.trim()
    };
    match title.to_lowercase().as_str() {
        "example"
        | "examples"
        | "instruction"
        | "instructions"
        | "template"
        | "draft"
        | "пример"
        | "примеры"
        | "инструкция"
        | "инструкции"
        | "шаблон"
        | "черновик" => Some(true),
        "observed facts" | "final status" | "наблюдаемые факты" | "итоговый статус" => {
            Some(false)
        }
        _ => None,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Provenance {
    language: Language,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) antecedent_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) antecedent_visual: Option<super::visual::Location>,
}

#[derive(Default)]
pub(super) struct Context {
    antecedent: Option<(Language, Actor)>,
    introduced: bool,
}

pub(super) struct Actor {
    pub name: String,
    pub line: usize,
}

pub(super) struct Statement {
    pub fact: Fact,
    pub provenance: Provenance,
    pub actor: Option<Actor>,
}

impl Context {
    pub(super) fn assertion(&mut self, original: &str, line: usize) -> Option<Statement> {
        let antecedent = self.antecedent.take();
        let clause = original.strip_suffix('.').unwrap_or(original);
        let normalized = clause.replace("подтвердил(а)", "подтвердил");
        let tokens = normalized.split_whitespace().collect::<Vec<_>>();
        let lower = tokens
            .iter()
            .map(|word| word.to_lowercase())
            .collect::<Vec<_>>();
        let words = lower.iter().map(String::as_str).collect::<Vec<_>>();
        if let Some((language, name)) = introduction(clause, &tokens, &words) {
            if !self.introduced {
                self.antecedent = Some((language, Actor { name, line }));
                self.introduced = true;
            }
            return None;
        }
        if let Some((fact, language)) = processing(&words).or_else(|| passive_receipt(&words)) {
            return Some(Statement {
                fact,
                provenance: Provenance {
                    language,
                    antecedent_line: None,
                    antecedent_visual: None,
                },
                actor: None,
            });
        }
        let (language, negated, subject) = active_receipt(&words)?;
        let (actor, antecedent_line) =
            match subject_kind(&tokens[..subject], &words[..subject], language)? {
                Subject::Unnamed => (None, None),
                Subject::Named(name) => (Some(Actor { name, line }), None),
                Subject::Pronoun => {
                    let (_, actor) = antecedent.filter(|(observed, _)| *observed == language)?;
                    let line = actor.line;
                    (Some(actor), Some(line))
                }
            };
        Some(Statement {
            fact: Fact::Receipt(!negated),
            provenance: Provenance {
                language,
                antecedent_line,
                antecedent_visual: None,
            },
            actor,
        })
    }
}

fn introduction(clause: &str, tokens: &[&str], words: &[&str]) -> Option<(Language, String)> {
    if let [name @ .., "is", "the", "recipient" | "addressee"] = words {
        let tokens = &tokens[..name.len()];
        return proper_name(tokens, Language::En).then(|| (Language::En, tokens.join(" ")));
    }
    let (name, role) = clause.split_once(['—', '–'])?;
    matches!(
        role.trim().to_lowercase().as_str(),
        "получатель" | "получательница" | "адресат"
    )
    .then_some(())?;
    let name = name.split_whitespace().collect::<Vec<_>>();
    proper_name(&name, Language::Ru).then(|| (Language::Ru, name.join(" ")))
}

fn document_processing<'a>(words: &'a [&'a str]) -> Option<(Language, &'a [&'a str])> {
    match words {
        ["обработка", "документа", rest @ ..] | ["обработка", rest @ ..] => {
            Some((Language::Ru, rest))
        }
        ["processing", "of", "the", "document", rest @ ..]
        | ["the", "document", "processing", rest @ ..]
        | ["document", "processing", rest @ ..]
        | ["processing", rest @ ..] => Some((Language::En, rest)),
        _ => None,
    }
}

fn processing(words: &[&str]) -> Option<(Fact, Language)> {
    use ProcessingStatus::{Complete, Declined, Pending};
    let (language, predicate) = document_processing(words)?;
    let (negated, state) = match (language, predicate) {
        (Language::Ru, ["не", state @ ..]) => (true, state),
        (Language::Ru, state) => (false, state),
        (Language::En, ["is", "not", state @ ..]) => (true, state),
        (Language::En, ["is", state @ ..]) => (false, state),
        (
            Language::En,
            [
                "was",
                "not",
                state @ ("completed" | "declined" | "rejected"),
            ],
        ) => (true, std::slice::from_ref(state)),
        (Language::En, ["was", state @ ("completed" | "declined" | "rejected")]) => {
            (false, std::slice::from_ref(state))
        }
        _ => return None,
    };
    let status = match (language, state) {
        (Language::Ru, ["завершена"]) | (Language::En, ["complete" | "completed"]) => {
            Complete
        }
        (Language::Ru, ["продолжается"]) | (Language::En, ["pending"] | ["in", "progress"]) => {
            Pending
        }
        (Language::Ru, ["отклонена"]) | (Language::En, ["declined" | "rejected"]) => {
            Declined
        }
        _ => return None,
    };
    let fact = if negated {
        Fact::ProcessingNegated(status)
    } else {
        Fact::Processing(status)
    };
    Some((fact, language))
}

fn passive_receipt(words: &[&str]) -> Option<(Fact, Language)> {
    let words = words.strip_prefix(&["the"]).unwrap_or(words);
    match words {
        ["получение", "документа", rest @ ..] | ["получение", rest @ ..] => {
            match rest {
                ["подтверждено"] => Some((Fact::Receipt(true), Language::Ru)),
                ["не", "подтверждено"] => Some((Fact::Receipt(false), Language::Ru)),
                _ => None,
            }
        }
        ["receipt", "of", "the", "document", rest @ ..] | ["receipt", rest @ ..] => match rest {
            ["confirmed"] | ["was" | "is", "confirmed"] => {
                Some((Fact::Receipt(true), Language::En))
            }
            ["was" | "is", "not", "confirmed"] => Some((Fact::Receipt(false), Language::En)),
            _ => None,
        },
        _ => None,
    }
}

fn active_receipt(words: &[&str]) -> Option<(Language, bool, usize)> {
    let object = words
        .iter()
        .position(|word| matches!(*word, "получение" | "receipt"))?;
    let predicate = &words[..object];
    let predicate = if words[object] == "receipt" {
        predicate.strip_suffix(&["the"]).unwrap_or(predicate)
    } else {
        predicate
    };
    let (language, negated, subject) = match predicate {
        [
            actor @ ..,
            "не",
            "подтвердил" | "подтвердила" | "подтвердили",
        ] => (Language::Ru, true, actor),
        [actor @ .., "подтвердил" | "подтвердила" | "подтвердили"] => {
            (Language::Ru, false, actor)
        }
        [actor @ .., "did", "not", "confirm"] => (Language::En, true, actor),
        [actor @ .., "confirmed"] => (Language::En, false, actor),
        _ => return None,
    };
    let qualifier = match (language, &words[object..]) {
        (Language::Ru, ["получение", "документа", rest @ ..] | ["получение", rest @ ..])
        | (
            Language::En,
            ["receipt", "of", "the", "document", rest @ ..] | ["receipt", rest @ ..],
        ) => rest,
        _ => return None,
    };
    (qualifier.is_empty() || receipt_date(language, qualifier)).then_some((
        language,
        negated,
        subject.len(),
    ))
}

fn receipt_date(language: Language, words: &[&str]) -> bool {
    let day = match (language, words) {
        (
            Language::Ru,
            [
                day,
                "января" | "февраля" | "марта" | "апреля" | "мая" | "июня" | "июля" | "августа"
                | "сентября" | "октября" | "ноября" | "декабря",
            ],
        ) => day,
        (
            Language::En,
            [
                "on",
                "january" | "february" | "march" | "april" | "may" | "june" | "july" | "august"
                | "september" | "october" | "november" | "december",
                day,
            ],
        ) => day,
        _ => return false,
    };
    day.parse::<u8>().is_ok_and(|day| (1..=31).contains(&day))
}

enum Subject {
    Unnamed,
    Named(String),
    Pronoun,
}

fn subject_kind(tokens: &[&str], words: &[&str], language: Language) -> Option<Subject> {
    let name = match (language, words) {
        (Language::Ru, ["он" | "она"]) | (Language::En, ["he" | "she" | "they"]) => {
            return Some(Subject::Pronoun);
        }
        (
            Language::Ru,
            [
                "получатель" | "получательница" | "адресат" | "получатели",
                name @ ..,
            ],
        )
        | (
            Language::En,
            ["the", "recipient" | "addressee" | "recipients", name @ ..]
            | ["recipient" | "addressee" | "recipients", name @ ..],
        ) => {
            if name.is_empty() || private_subject_code(name) {
                return Some(Subject::Unnamed);
            }
            &tokens[tokens.len() - name.len()..]
        }
        _ => tokens,
    };
    proper_name(name, language).then(|| Subject::Named(name.join(" ")))
}

fn proper_name(words: &[&str], language: Language) -> bool {
    !words.is_empty()
        && words.len() <= 3
        && words.iter().all(|word| {
            !matches!(
                word.to_lowercase().as_str(),
                "and"
                    | "or"
                    | "if"
                    | "unless"
                    | "when"
                    | "whether"
                    | "please"
                    | "say"
                    | "write"
                    | "print"
                    | "not"
                    | "never"
                    | "no"
                    | "maybe"
                    | "reported"
                    | "и"
                    | "или"
                    | "если"
                    | "когда"
                    | "запишите"
                    | "скажите"
                    | "не"
                    | "нет"
                    | "якобы"
                    | "возможно"
            ) && word.chars().next().is_some_and(char::is_uppercase)
                && word.chars().count() >= 2
                && word.chars().all(|ch| {
                    ch.is_alphabetic()
                        && match language {
                            Language::En => {
                                matches!(ch, 'A'..='Z' | 'a'..='z' | '\u{00c0}'..='\u{024f}')
                            }
                            Language::Ru => matches!(ch, '\u{0400}'..='\u{052f}'),
                        }
                })
        })
}

fn private_subject_code(words: &[&str]) -> bool {
    let [code] = words else { return false };
    code.split_once('_').is_some_and(|(prefix, value)| {
        matches!(prefix, "user" | "пользователь")
            && !value.is_empty()
            && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}
