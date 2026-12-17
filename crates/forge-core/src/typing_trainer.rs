use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Content, Error, Result};

pub(crate) const TYPE_ID: &str = "forge.typing-trainer";

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Document {
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<Mode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    categories: Option<Vec<Category>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    languages: Option<Vec<Language>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cases: Option<Vec<LetterCase>>,
    custom_text: String,
    sound: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_minutes: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_result: Option<TrainingResult>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Suggested,
    Custom,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Category {
    Letters,
    Words,
    Phrases,
    Sentences,
    Punctuation,
    Digits,
    Symbols,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Language {
    Ru,
    En,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum LetterCase {
    Lower,
    Upper,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TrainingResult {
    duration_ms: u64,
    attempts: u64,
    correct_attempts: u64,
    correct: u64,
    errors: Vec<TypingError>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TypingError {
    expected: String,
    entered: String,
    count: u64,
}

impl Document {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let document: Self = serde_json::from_str(payload)?;
        document.validate()?;
        Ok(document)
    }

    fn validate(&self) -> Result<()> {
        if self.custom_text.encode_utf16().count() > 8192
            || self
                .categories
                .as_ref()
                .is_some_and(|items| items.len() > 7)
            || self.languages.as_ref().is_some_and(|items| items.len() > 2)
            || self.cases.as_ref().is_some_and(|items| items.len() > 2)
            || self
                .duration_minutes
                .is_some_and(|minutes| !(1..=60).contains(&minutes))
        {
            return Err(Error::Invalid("Invalid Typing Trainer settings"));
        }
        if self.last_result.as_ref().is_some_and(|result| {
            result.duration_ms == 0
                || result.attempts == 0
                || result.correct > result.correct_attempts
                || result.correct_attempts > result.attempts
                || result.errors.len() > 5
                || result.errors.iter().any(|error| {
                    error.count == 0
                        || error.count > result.attempts - result.correct_attempts
                        || error.expected.is_empty()
                        || error.expected.len() > 256
                        || error.entered.is_empty()
                        || error.entered.len() > 256
                })
        }) {
            return Err(Error::Invalid("Invalid Typing Trainer result"));
        }
        Ok(())
    }

    pub(crate) fn update(content: &mut Content, value: Value) -> Result<()> {
        let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
        else {
            return Err(Error::Invalid("Typing Trainer object is required"));
        };
        if type_id != TYPE_ID {
            return Err(Error::Invalid("Typing Trainer object is required"));
        }
        let document: Self = serde_json::from_value(value)?;
        document.validate()?;
        *payload = serde_json::to_string(&document)?;
        Ok(())
    }

    pub(crate) fn clear_copied_result(content: &mut Content) -> Result<()> {
        if let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
            && type_id == TYPE_ID
        {
            let mut document = Self::decode(payload)?;
            document.last_result = None;
            *payload = serde_json::to_string(&document)?;
        }
        Ok(())
    }
}
