use std::{io::Write, path::Path};

use super::super::{
    SourceFile,
    content_redaction::{
        office::{self, RenderInput},
        word,
    },
    digest,
    privacy::{receipts::PagePixels, source_snapshot::SourceSnapshot},
};
use crate::{AssetFormat, Error, Project, Result, assets::publish_export};

pub(super) fn source_limit(format: AssetFormat) -> u64 {
    if format == AssetFormat::Docx || office::supported(format) {
        office::MAX_OFFICE_BYTES
    } else {
        2 * 1024 * 1024
    }
}

pub(super) fn render_failed() -> Error {
    Error::Link(
        "CLEAN_PDF_RENDER_FAILED",
        "No complete verified page plan was available for this file",
    )
}

pub(super) struct Document(RenderInput);

impl Document {
    pub(super) fn staged_bytes<'a>(&'a self, source: &'a [u8]) -> &'a [u8] {
        self.0.bytes.as_deref().unwrap_or(source)
    }

    pub(super) fn staged_digest(&self, source: &[u8]) -> String {
        digest(self.staged_bytes(source))
    }

    pub(super) fn check_page_plan(&self, plan: &[u8]) -> Result<()> {
        if self.0.pages.is_none() && self.0.sheets.is_none() {
            return Ok(());
        }
        let pages: Vec<PagePixels> = serde_json::from_slice(plan).map_err(|_| render_failed())?;
        if self
            .0
            .pages
            .is_some_and(|count| pages.len() != count as usize)
            || self
                .0
                .sheets
                .as_ref()
                .is_some_and(|sheets| pages.len() < sheets.len())
        {
            return Err(Error::Link(
                "CLEAN_DOCUMENT_COVERAGE",
                "The rendered PDF does not cover the required Office pages",
            ));
        }
        Ok(())
    }

    pub(super) fn stage(
        &self,
        format: AssetFormat,
        source: &[u8],
        sha256: &str,
        destination: &Path,
    ) -> Result<serde_json::Value> {
        let bytes = self.staged_bytes(source);
        publish_export(destination, |output| Ok(output.write_all(bytes)?))?;
        let mut snapshot = serde_json::json!({ "sha256": sha256, "stagedSha256": digest(bytes), "format": format });
        if let Some(pages) = self.0.pages {
            snapshot["expectedPages"] = pages.into();
        }
        if let Some(sheets) = &self.0.sheets {
            snapshot["expectedSheets"] = serde_json::to_value(sheets)?;
        }
        Ok(snapshot)
    }
}

pub(super) fn prepare(format: AssetFormat, source: &[u8]) -> Result<Document> {
    if office::supported(format) {
        return office::prepare(format, source).map(Document);
    }
    let bytes = if format == AssetFormat::Docx {
        Some(word::prepare_cleaner(source)?)
    } else {
        validate_text(source)?;
        None
    };
    Ok(Document(RenderInput {
        bytes,
        pages: None,
        sheets: None,
    }))
}

fn validate_text(source: &[u8]) -> Result<()> {
    let valid = match source {
        [0xff, 0xfe, units @ ..] | [0xfe, 0xff, units @ ..] => {
            units.len().is_multiple_of(2)
                && char::decode_utf16(units.chunks_exact(2).map(|pair| {
                    if source[0] == 0xff {
                        u16::from_le_bytes([pair[0], pair[1]])
                    } else {
                        u16::from_be_bytes([pair[0], pair[1]])
                    }
                }))
                .all(|scalar| scalar.is_ok())
        }
        bytes => std::str::from_utf8(bytes).is_ok(),
    };
    if !valid {
        return Err(Error::Link(
            "CLEAN_TEXT_ENCODING",
            "Use valid UTF-8 or UTF-16 with a byte-order mark",
        ));
    }
    Ok(())
}

pub(super) fn stage(
    project: &Project,
    file: &mut SourceFile,
    format: AssetFormat,
    destination: &Path,
) -> Result<serde_json::Value> {
    let (source, identity) =
        SourceSnapshot::read(project, file, source_limit(format), || Ok(()))?.into_parts();
    prepare(format, &source)?.stage(format, &source, &identity.sha256, destination)
}
