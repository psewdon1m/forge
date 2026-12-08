use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(super) const PATH_PRESENT: &str = "Private path present";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Protection {
    SourceEmbeddedPath,
}

pub(super) fn hide_text(value: &mut String) -> Option<Protection> {
    if is_path(value) {
        *value = PATH_PRESENT.into();
        Some(Protection::SourceEmbeddedPath)
    } else {
        None
    }
}

pub(super) fn contains_path(value: &Value) -> bool {
    match value {
        Value::String(text) => is_path(text),
        Value::Array(items) => items.iter().any(contains_path),
        Value::Object(fields) => fields
            .iter()
            .any(|(key, value)| is_path(key) || contains_path(value)),
        _ => false,
    }
}

pub(super) fn hide_value(value: &mut Value) -> Option<Protection> {
    if !contains_path(value) {
        return None;
    }
    redact_paths(value);
    Some(Protection::SourceEmbeddedPath)
}

fn redact_paths(value: &mut Value) {
    match value {
        Value::String(text) => {
            hide_text(text);
        }
        Value::Array(items) => items.iter_mut().for_each(redact_paths),
        Value::Object(fields) => fields.retain(|key, value| {
            if is_path(key) {
                return false;
            }
            redact_paths(value);
            true
        }),
        _ => {}
    }
}

pub(super) fn is_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.windows(3).enumerate().any(|(index, part)| {
        part[0].is_ascii_alphabetic()
            && part[1] == b':'
            && matches!(part[2], b'/' | b'\\')
            && (index == 0 || !bytes[index - 1].is_ascii_alphanumeric())
    }) || value.contains("\\\\")
        || [
            "/home/",
            "/Users/",
            "/tmp/",
            "/var/",
            "/etc/",
            "/private/",
            "file://",
        ]
        .iter()
        .any(|prefix| value.contains(prefix))
}
