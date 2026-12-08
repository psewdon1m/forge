use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
};

use super::*;
use crate::local_tool::{ToolOutput, run_bounded};

fn verifier() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("FORGE_C2PA_EXECUTABLE").map(PathBuf::from) {
        return (path.is_absolute() && path.is_file()).then_some(path);
    }
    let executable = format!("c2patool{}", std::env::consts::EXE_SUFFIX);
    let file = std::env::current_exe()
        .ok()?
        .parent()?
        .join("metadata-tools")
        .join("file-intelligence")
        .join(executable);
    file.is_file().then_some(file)
}

fn anchor_file(program: &Path) -> PathBuf {
    std::env::var_os("FORGE_C2PA_TRUST_ANCHORS")
        .map(PathBuf::from)
        .unwrap_or_else(|| program.with_file_name("trust-anchors.pem"))
}

pub(in crate::project::analysis::metadata) fn reader_inputs() -> [Option<PathBuf>; 2] {
    let tool = verifier();
    let trust = tool.as_deref().map(anchor_file);
    [tool, trust]
}

fn anchors(program: &Path) -> Option<(String, String)> {
    let path = anchor_file(program);
    if !path.is_absolute() || fs::metadata(&path).ok()?.len() > 512 * 1024 {
        return None;
    }
    let data = fs::read_to_string(path).ok()?;
    let hash = digest(data.as_bytes());
    Some((data, hash))
}

fn media_extension(mime: &str, name: &str) -> Option<&'static str> {
    Some(match mime {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/tiff" => "tiff",
        "image/avif" => "avif",
        "image/heic" => "heic",
        "image/heif" => "heif",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "audio/mp4" => "m4a",
        "audio/mpeg" => "mp3",
        "audio/wav" => "wav",
        "application/pdf" => "pdf",
        "image/svg+xml" if name.to_ascii_lowercase().ends_with(".svg") => "svg",
        _ => return None,
    })
}

pub(super) fn inspect(
    report: &mut ForensicReport,
    mime: &str,
    name: &str,
    bytes: &[u8],
) -> Result<()> {
    let Some(extension) = media_extension(mime, name) else {
        return Ok(());
    };
    let Some(program) = verifier() else {
        report.check(
            "Content Credentials signature",
            "unavailable",
            "The C2PA verifier is not installed.",
        );
        return Ok(());
    };
    let scratch = Scratch::new(&format!("asset.{extension}"), bytes)?;
    inspect_prepared(report, &program, &scratch)
}

pub(super) fn inspect_stream(
    report: &mut ForensicReport,
    project: &Project,
    asset: &mut SourceFile,
) -> Result<()> {
    if asset.bytes() > MAX_SPACE_IMPORT_BYTES {
        return Ok(());
    }
    let (_, file) = asset.open_for_inspection(project)?;
    let mut header = Vec::new();
    file.take(HEADER_LIMIT as u64).read_to_end(&mut header)?;
    let inspection = Inspection::new(details::detect(&header, asset.name()), String::new());
    let Some(extension) = media_extension(&inspection.mime, asset.name()) else {
        return Ok(());
    };
    let Some(program) = verifier() else {
        report.check(
            "Content Credentials signature",
            "unavailable",
            "The C2PA verifier is not installed.",
        );
        return Ok(());
    };
    let scratch = Scratch::new(&format!("asset.{extension}"), &[])?;
    let mut output = fs::OpenOptions::new().write(true).open(&scratch.file)?;
    let sha = super::super::semantic::copy_verified_media(project, asset, &mut output, || Ok(()))?;
    drop(output);
    report.file_sha256 = Some(sha);
    inspect_prepared(report, &program, &scratch)
}

fn inspect_prepared(report: &mut ForensicReport, program: &Path, scratch: &Scratch) -> Result<()> {
    let configured = anchors(program);
    let options = json!({
        "core": {"allowed_network_hosts": [], "allow_redirects": false},
        "verify": {"verify_trust": true, "ocsp_fetch": false, "remote_manifest_fetch": false, "verify_after_reading": true},
    });
    let settings = scratch.directory.join("forge-c2pa.json");
    fs::write(&settings, encode(&options)?)?;
    let source = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .expect("generated C2PA source name");
    let trust_file = scratch.directory.join("forge-anchors.pem");
    let mut arguments = vec![source, "--settings", "forge-c2pa.json", "--detailed"];
    if let Some((pem, _)) = &configured {
        if let Err(error) = fs::write(&trust_file, pem) {
            let _ = fs::remove_file(settings);
            return Err(error.into());
        }
        arguments.extend(["trust", "--trust_anchors", "forge-anchors.pem"]);
    }
    let result = run_bounded(
        program,
        &scratch.directory,
        &arguments,
        Stdio::null(),
        (Duration::from_secs(20), 4 * 1024 * 1024),
        &mut || Ok(()),
    );
    let _ = fs::remove_file(settings);
    let _ = fs::remove_file(trust_file);
    let output = match result? {
        ToolOutput::Complete(output) => output,
        ToolOutput::OutputLimit | ToolOutput::TimedOut => {
            report.check(
                "Content Credentials signature",
                "limit",
                "The C2PA verifier reached its time or output limit.",
            );
            return Ok(());
        }
        ToolOutput::Failed => {
            report.check(
                "Content Credentials signature",
                "partial",
                "The verifier returned no readable local C2PA manifest.",
            );
            return Ok(());
        }
    };
    let Some(result) = serde_json::from_slice::<Json>(&output).ok() else {
        report.check(
            "Content Credentials signature",
            "partial",
            "The verifier returned an unreadable validation report.",
        );
        return Ok(());
    };
    let active = result
        .get("active_manifest")
        .and_then(Json::as_str)
        .filter(|label| !label.is_empty());
    let validation = result.pointer("/validation_results/activeManifest");
    let codes = |field: &str| -> Vec<&str> {
        validation
            .and_then(|status| status.get(field))
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
            .filter_map(|row| row.get("code").and_then(Json::as_str))
            .filter(|code| {
                code.len() <= 128
                    && code.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')
                    })
            })
            .take(96)
            .collect()
    };
    let state = result.get("validation_state").and_then(Json::as_str);
    let success = codes("success");
    let failures = codes("failure");
    let crypto = success.contains(&"claimSignature.validated");
    let binding = success.iter().any(|code| {
        matches!(
            *code,
            "assertion.dataHash.match"
                | "assertion.bmffHash.match"
                | "assertion.boxesHash.match"
                | "assertion.collectionHash.match"
        )
    });
    let outcome = match (active, state, crypto, binding) {
        (Some(_), Some("Trusted"), true, true) => "trusted",
        (Some(_), Some("Valid"), true, true) => "validUntrusted",
        (Some(_), Some("Invalid"), _, _) => "invalid",
        _ => "incomplete",
    };
    report.finding("c2paValidation", "C2PA cryptographic validation",
        if outcome == "trusted" { Confidence::Verified } else { Confidence::Observed },
        "C2PA SDK (c2patool)", json!({
            "outcome": outcome, "claimSignatureValidated": crypto, "assetBindingValidated": binding,
            "successCodes": success, "failureCodes": failures, "informationalCodes": codes("informational"),
            "trustAnchorsSha256": configured.as_ref().map(|(_, hash)| hash),
            "onlineRevocationChecked": false,
        }));
    report.check(
        "Content Credentials signature",
        if outcome == "incomplete" {
            "partial"
        } else {
            "complete"
        },
        "Validated the local manifest, asset binding and signer trust offline.",
    );
    Ok(())
}
