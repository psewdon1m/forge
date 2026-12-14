use std::{fs, io::Write, path::Path};
use uuid::Uuid;

use super::super::{
    SourceFile,
    content_redaction::{
        office::{self, RenderInput},
        word,
    },
    digest,
    privacy::{receipts::PagePixels, source_snapshot::SourceSnapshot},
};
use crate::{AssetFormat, Error, Project, Result, assets::publish_export, text_input};

pub(super) fn source_limit(format: AssetFormat) -> u64 {
    if format == AssetFormat::Docx || office::supported(format) {
        office::MAX_OFFICE_BYTES
    } else {
        text_input::MAX_DOCUMENT_BYTES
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
        text_input::stage_literal(
            source,
            format,
            Error::Link(
                "CLEAN_TEXT_ENCODING",
                "Use valid UTF-8, UTF-16 with a BOM, or recognizable Windows-1251 text",
            ),
        )?
    };
    Ok(Document(RenderInput {
        bytes,
        pages: None,
        sheets: None,
    }))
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

pub(super) fn stage_pdf(
    project: &Project,
    file: &mut SourceFile,
    destination: &Path,
) -> Result<serde_json::Value> {
    let unavailable = || {
        Error::Link(
            "PRIVACY_WORK_UNAVAILABLE",
            "Stage the PDF in the private workspace",
        )
    };
    let root = crate::local_tool::private_work_root()?.ok_or_else(unavailable)?;
    let parent = destination.parent().ok_or_else(unavailable)?;
    let payload = fs::canonicalize(parent).map_err(|_| unavailable())?;
    let lease = payload.parent().ok_or_else(unavailable)?;
    let managed = lease
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix("work-"))
        .is_some_and(|id| Uuid::parse_str(id).is_ok());
    if !destination.is_absolute()
        || payload.file_name().is_none_or(|name| name != "payload")
        || lease.parent() != Some(root.as_path())
        || !managed
    {
        return Err(unavailable());
    }
    let destination = payload.join(destination.file_name().ok_or_else(unavailable)?);
    Ok(serde_json::to_value(project.stage_privacy_document(
        file,
        AssetFormat::Pdf,
        false,
        &destination,
    )?)?)
}
