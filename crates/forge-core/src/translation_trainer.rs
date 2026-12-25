use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Content, Error, Result};

pub(crate) const TYPE_ID: &str = "forge.translation-trainer";

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Document {
    direction: Direction,
    category: Category,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_result: Option<PracticeResult>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Direction {
    #[default]
    RuEn,
    EnRu,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Category {
    #[default]
    Expressions,
    Sentences,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PracticeResult {
    direction: Direction,
    category: Category,
    total: u32,
    matched: u32,
    self_accepted: u32,
    skipped: u32,
}

impl Document {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let document: Self = serde_json::from_str(payload)?;
        document.validate()?;
        Ok(document)
    }

    fn validate(&self) -> Result<()> {
        if let Some(result) = &self.last_result {
            let counted = u64::from(result.matched)
                + u64::from(result.self_accepted)
                + u64::from(result.skipped);
            if result.total == 0 || counted > u64::from(result.total) {
                return Err(Error::Invalid("Invalid Translation Trainer result"));
            }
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
            return Err(Error::Invalid("Translation Trainer object is required"));
        };
        if type_id != TYPE_ID {
            return Err(Error::Invalid("Translation Trainer object is required"));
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
