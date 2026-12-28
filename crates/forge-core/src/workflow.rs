use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Content, Error, GalleryItem, Result};

pub(crate) const LAYOUT: &str = "forge.layout";
pub(crate) const DOCUMENTS: &str = "forge.documents";
pub(crate) const CONVERTER: &str = "forge.converter";
pub(crate) const COMPRESSOR: &str = "forge.compressor";
pub(crate) const METADATA_CLEANER: &str = "forge.metadata-cleaner";
pub(crate) const CONTENT_REDACTION: &str = "forge.content-redaction";
pub(crate) const SEMANTIC_DEIDENTIFICATION: &str = "forge.semantic-deidentification";

pub(crate) fn privacy_producer(kind: &str) -> bool {
    matches!(
        kind,
        METADATA_CLEANER | CONTENT_REDACTION | SEMANTIC_DEIDENTIFICATION
    )
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CleanerMode {
    #[default]
    Balance,
    Full,
    Safe,
    Uncompromising,
}

impl CleanerMode {
    pub(crate) fn full(self) -> bool {
        self == Self::Full
    }

    pub(crate) fn versioned(self) -> bool {
        matches!(self, Self::Safe | Self::Uncompromising)
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Balance => "Balance",
            Self::Full => "Full",
            Self::Safe => "Safe",
            Self::Uncompromising => "Uncompromising",
        }
    }
}
pub(crate) const SAVER: &str = "forge.saver";
pub(crate) const INDICATOR: &str = "forge.indicator";
pub(crate) const SIGNAL_SCHEDULE: &str = "forge.signal-schedule";
pub(crate) const SIGNAL_DELAY: &str = "forge.signal-delay";
pub(crate) const COLOR: &str = "forge.color";
pub(crate) fn signal(kind: &str) -> bool {
    matches!(
        kind,
        "forge.signal"
            | "forge.signal-button"
            | SIGNAL_SCHEDULE
            | "forge.signal-timer"
            | SIGNAL_DELAY
    )
}

pub(crate) fn accepts_calendar_schedule(content: &Content) -> bool {
    match content {
        Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } => {
            type_id == SIGNAL_SCHEDULE
                || (type_id == "forge.signal"
                    && Document::decode(payload)
                        .is_ok_and(|document| document.config["mode"] == "date"))
        }
        _ => false,
    }
}
pub(crate) fn exposure_scope(kind: &str) -> bool {
    matches!(
        kind,
        "forge.false-color" | "forge.stop-zone" | "forge.zebra"
    )
}

pub(crate) fn scope(kind: &str) -> bool {
    matches!(
        kind,
        "forge.vectorscope"
            | "forge.histogram"
            | "forge.rgb-parade"
            | "forge.waveform"
            | "forge.wavelength"
    ) || exposure_scope(kind)
}

pub(crate) fn audio_scope(kind: &str) -> bool {
    matches!(
        kind,
        "forge.frequency-spectrum"
            | "forge.spectrogram"
            | "forge.audio-waveform"
            | "forge.oscilloscope"
    )
}

pub(crate) const TERMINAL: &str = "forge.terminal";
pub(crate) const EDITOR: &str = "forge.simple-editor";

pub(crate) fn editor_format(format: crate::AssetFormat) -> bool {
    use crate::AssetFormat::*;
    matches!(
        format,
        Txt | Md
            | Py
            | Json
            | Pdf
            | Docx
            | Csv
            | Tsv
            | Xlsx
            | Jpeg
            | Png
            | Webp
            | Tiff
            | Mp4
            | Mov
            | Mkv
            | Webm
    )
}

pub(crate) fn editor_media_kind(format: crate::AssetFormat) -> Option<&'static str> {
    use crate::AssetFormat::*;
    match format {
        Jpeg | Png | Webp | Tiff => Some("photo"),
        Mp4 | Mov | Mkv | Webm => Some("video"),
        _ => None,
    }
}

pub(crate) fn editor_preset(content: &Content, format: crate::AssetFormat) -> Option<Value> {
    let Content::Portal {
        type_id,
        schema_version: 1,
        payload,
        ..
    } = content
    else {
        return None;
    };
    if type_id != EDITOR {
        return None;
    }
    let saved: Value = serde_json::from_str(payload).ok()?;
    let preset = saved.get("config")?.get("mediaPreset")?;
    let kind = editor_media_kind(format)?;
    (preset["kind"].as_str() == Some(kind) && preset["recipe"].is_object())
        .then(|| preset["recipe"].clone())
}

pub(crate) fn clear_other_editor_preset(content: &mut Content, format: crate::AssetFormat) {
    if editor_preset(content, format).is_none()
        && let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
        && type_id == EDITOR
        && serde_json::from_str::<Value>(payload)
            .is_ok_and(|value| value["config"].get("mediaPreset").is_some())
    {
        *payload = "{}".into();
    }
}

pub(crate) fn known(kind: &str) -> bool {
    signal(kind)
        || matches!(
            kind,
            DOCUMENTS
                | TERMINAL
                | CONVERTER
                | COMPRESSOR
                | METADATA_CLEANER
                | CONTENT_REDACTION
                | SEMANTIC_DEIDENTIFICATION
                | SAVER
                | EDITOR
                | LAYOUT
        )
}

pub(crate) fn accepts_signal(kind: &str) -> bool {
    matches!(kind, INDICATOR | SIGNAL_DELAY | crate::cinema::TYPE_ID)
        || (known(kind) && !signal(kind))
}

pub(crate) fn produces_files(kind: &str) -> bool {
    matches!(
        kind,
        DOCUMENTS
            | CONVERTER
            | COMPRESSOR
            | METADATA_CLEANER
            | CONTENT_REDACTION
            | SEMANTIC_DEIDENTIFICATION
            | EDITOR
            | LAYOUT
    )
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Document {
    pub config: Value,
    pub output: Vec<GalleryItem>,
    #[serde(rename = "layoutImports", skip_serializing_if = "Vec::is_empty")]
    pub layout_imports: Vec<GalleryItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive: Option<GalleryItem>,
    #[serde(rename = "archiveName", skip_serializing_if = "Option::is_none")]
    pub archive_name: Option<String>,
}

impl Document {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let document: Self = serde_json::from_str(payload)
            .map_err(|_| Error::Invalid("Invalid workflow settings"))?;
        if (!document.config.is_object() && !document.config.is_null())
            || serde_json::to_vec(&document.config)?.len() > 384 * 1024
            || document.output.len() > 5000
            || document.layout_imports.len() > 5000
        {
            return Err(Error::Invalid(
                "Workflow settings or output exceed the supported size",
            ));
        }
        if let Some(name) = &document.archive_name {
            crate::model::validate_label(name)?;
            if !name.ends_with(".zip")
                || name.contains(['/', '\\'])
                || (document.output.is_empty() && document.archive.is_none())
            {
                return Err(Error::Invalid("Invalid Documentary revision name"));
            }
        }
        if let Some(archive) = document.archive
            && (document.archive_name.is_none()
                || archive.asset_id.is_nil()
                || archive.version_id.is_nil()
                || document
                    .output
                    .iter()
                    .any(|item| item.version_id == archive.version_id))
        {
            return Err(Error::Invalid("Invalid Documentary archive"));
        }
        Ok(document)
    }

    pub(crate) fn from_content(content: &Content) -> Result<Self> {
        match content {
            Content::Portal {
                type_id,
                schema_version: 1,
                payload,
                ..
            } if known(type_id) || exposure_scope(type_id) || type_id == COLOR => {
                let document = Self::decode(payload)?;
                if type_id == DOCUMENTS
                    && let Some(value) = document.config.get("revisionSources")
                    && !value.as_u64().is_some_and(|mask| (1..=7).contains(&mask))
                {
                    return Err(Error::Invalid("Select at least one Documentation source"));
                }
                if type_id == SIGNAL_DELAY {
                    document.validate_signal_delay()?;
                }
                if type_id == COLOR
                    && let Some(hex) = document.config.get("hex")
                    && !hex.as_str().is_some_and(|hex| {
                        hex.strip_prefix('#').is_some_and(|digits| {
                            digits.len() == 6
                                && digits.bytes().all(|digit| digit.is_ascii_hexdigit())
                        })
                    })
                {
                    return Err(Error::Invalid("Choose a six-digit hexadecimal color"));
                }
                if type_id == METADATA_CLEANER {
                    document.cleaner_mode()?;
                }
                if type_id == SEMANTIC_DEIDENTIFICATION {
                    crate::project::semantic::validate_policy(&document.config)?;
                }
                Ok(document)
            }
            _ => Err(Error::Invalid("Choose a workflow object")),
        }
    }

    fn validate_signal_delay(&self) -> Result<()> {
        if let Some(seconds) = self.config.get("seconds")
            && !seconds
                .as_u64()
                .is_some_and(|seconds| (1..=86_400).contains(&seconds))
        {
            return Err(Error::Invalid(
                "Signal Delay requires 1 to 86400 whole seconds",
            ));
        }
        Ok(())
    }

    pub(crate) fn cleaner_mode(&self) -> Result<CleanerMode> {
        let mode = self
            .config
            .get("mode")
            .map(|mode| serde_json::from_value::<CleanerMode>(mode.clone()))
            .transpose()
            .map_err(|_| Error::Invalid("Choose a supported Metadata Cleaner profile"))?;
        match (
            self.config
                .get("cleanerOptionsSchemaVersion")
                .and_then(Value::as_u64),
            mode,
        ) {
            (None, None) if self.config.get("cleanerOptionsSchemaVersion").is_none() => {
                Ok(CleanerMode::Balance)
            }
            (None, Some(mode))
                if self.config.get("cleanerOptionsSchemaVersion").is_none()
                    && !mode.versioned() =>
            {
                Ok(mode)
            }
            (Some(2), Some(mode)) if mode.versioned() => Ok(mode),
            _ => Err(Error::Invalid(
                "Choose an explicit Metadata Cleaner profile for these settings",
            )),
        }
    }

    pub(crate) fn update(
        content: &mut Content,
        config: Option<Value>,
        output: Option<Vec<GalleryItem>>,
        archive: Option<GalleryItem>,
        archive_name: Option<String>,
    ) -> Result<()> {
        let mut document = Self::from_content(content)?;
        if matches!(content, Content::Portal { type_id, .. } if exposure_scope(type_id))
            && (output.is_some()
                || config
                    .as_ref()
                    .is_some_and(|value| !value.is_object() || value.to_string().len() > 16 * 1024))
        {
            return Err(Error::Invalid("Invalid exposure monitor settings"));
        }
        if let Some(config) = config {
            document.config = config;
            if matches!(content, Content::Portal { type_id, .. } if type_id == SIGNAL_DELAY) {
                document.validate_signal_delay()?;
            }
            if matches!(content, Content::Portal { type_id, .. } if type_id == METADATA_CLEANER) {
                document.cleaner_mode()?;
            }
            if matches!(content, Content::Portal { type_id, .. } if type_id == SEMANTIC_DEIDENTIFICATION)
            {
                crate::project::semantic::validate_policy(&document.config)?;
            }
        }
        if let Some(output) = output {
            document.output = output;
            document.archive = archive;
            document.archive_name = archive_name;
        }
        let payload = serde_json::to_string(&document)?;
        Self::decode(&payload)?;
        let Content::Portal {
            payload: current, ..
        } = content
        else {
            unreachable!()
        };
        *current = payload;
        Ok(())
    }
}
