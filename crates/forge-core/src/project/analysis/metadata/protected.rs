use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(super) const PATH_PRESENT: &str = "Private path present";
const URL_PRESENT: &str = "Private URL present";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Protection {
    SourceEmbeddedPath,
}

pub(super) fn hide_text(value: &mut String) -> Option<Protection> {
    let label = if is_network_url(value) {
        URL_PRESENT
    } else if is_local_path(value) {
        PATH_PRESENT
    } else {
        return None;
    };
    *value = label.into();
    Some(Protection::SourceEmbeddedPath)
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
    is_local_path(value) || is_network_url(value)
}

fn is_network_url(value: &str) -> bool {
    value.match_indices("://").any(|(separator, _)| {
        let scheme = value.as_bytes()[..separator]
            .rsplit(|byte| !byte.is_ascii_alphanumeric() && !matches!(*byte, b'+' | b'-' | b'.'))
            .next()
            .unwrap_or_default();
        scheme.len() >= 2
            && scheme[0].is_ascii_alphabetic()
            && !scheme.eq_ignore_ascii_case(b"file")
            && value
                .as_bytes()
                .get(separator + 3)
                .is_some_and(|byte| !byte.is_ascii_whitespace() && !byte.is_ascii_control())
    })
}

fn is_local_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.windows(3).enumerate().any(|(index, part)| {
        part[0].is_ascii_alphabetic()
            && part[1] == b':'
            && matches!(part[2], b'/' | b'\\')
            && (index == 0 || !bytes[index - 1].is_ascii_alphanumeric())
    }) || value.contains("\\\\")
        || bytes
            .windows(7)
            .any(|prefix| prefix.eq_ignore_ascii_case(b"file://"))
        || ["/home/", "/Users/", "/tmp/", "/var/", "/etc/", "/private/"]
            .iter()
            .any(|prefix| value.contains(prefix))
}
