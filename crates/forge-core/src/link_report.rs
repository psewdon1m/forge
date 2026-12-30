use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Detail {
    run_id: Uuid,
    source: String,
    scheme: String,
    port: u16,
    expected: String,
    final_host: String,
    status: u16,
    mime: String,
    sensitive: bool,
    fragment: bool,
    query_count: u16,
    targets: Vec<String>,
    object: String,
    file: String,
    blocked: u32,
    mismatch: Vec<String>,
    findings: Vec<Finding>,
    coverage: Vec<Coverage>,
    warnings: Vec<String>,
    network: Vec<Event>,
    redirects: Vec<Redirect>,
    page: Option<Page>,
    qr: Option<Qr>,
    catalog: Option<Catalog>,
    repository: Option<Repository>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Finding {
    category: String,
    confidence: String,
    level: String,
    code: String,
    events: Vec<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Coverage {
    stage: String,
    state: String,
    count: u32,
    omitted: u32,
    reason: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Event {
    id: u32,
    request: u32,
    hop: u32,
    host: String,
    r#type: String,
    method: String,
    blocked: bool,
    reason: String,
    transport: String,
    initiator: String,
    sent: bool,
    responded: bool,
    status: u16,
    cached: Option<bool>,
    relation: String,
    source: String,
    field: String,
    r#match: String,
    elapsed: u32,
    error: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Redirect {
    id: u32,
    host: String,
    blocked: bool,
    committed: bool,
    status: u16,
    kind: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Page {
    forms: u32,
    fields: u32,
    scripts: u32,
    frames: u32,
    links: u32,
    passwords: u32,
    codes: u32,
    downloads: u32,
    images: u32,
    action_hosts: Vec<String>,
    snapshots: Vec<Snapshot>,
    foreign_password: bool,
    insecure_form: bool,
    impersonation: bool,
    command: bool,
    documentation: bool,
    scare: bool,
    refresh: bool,
    unique: u32,
    hosts: u32,
    actions: Vec<Action>,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Snapshot {
    ms: u32,
    forms: u32,
    passwords: u32,
    codes: u32,
    links: u32,
    frames: u32,
    read_frames: u32,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct Action {
    host: String,
    role: String,
    file: String,
    target: String,
    download: bool,
    count: u32,
    first: u32,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Qr {
    same_object: bool,
    same_url: bool,
    count: u32,
    hosts: Vec<String>,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Catalog {
    matches: bool,
    identity_conflict: bool,
    version: String,
    file_id: u64,
    size: u64,
    match_patterns: u32,
    api_permission_names: u32,
    broad_scope: bool,
    declared_none: bool,
    public_object_match: Option<bool>,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Repository {
    files: u32,
    hooks: u32,
    commands: u32,
    links: u32,
    code_links: u32,
    fork: bool,
    archive: bool,
    partial: bool,
}

fn allowed(value: &str, list: &str) -> bool {
    list.split(' ').any(|item| item == value)
}

pub(crate) fn valid_host(host: &str) -> bool {
    host.len() <= 255
        && (host.is_empty() || url::Host::parse(host).is_ok())
        && !host.starts_with(['-', '.'])
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_[]:".contains(&b))
}

impl Detail {
    pub(crate) fn validate(&self) -> Result<()> {
        let invalid = Error::Invalid("Invalid inspection details");
        if self.run_id.is_nil()
            || !allowed(&self.source, "manual linked saved_transformed unknown")
            || !allowed(&self.scheme, " https http")
            || !allowed(
                &self.object,
                " addon repository tree blob releases issues pull unknown",
            )
            || !valid_host(&self.expected)
            || !valid_host(&self.final_host)
            || self.targets.len() > 16
            || self.targets.iter().any(|host| !valid_host(host))
            || self.mismatch.len() > 12
            || self
                .mismatch
                .iter()
                .any(|s| !allowed(s, "input redirect final"))
            || self.mime.len() > 80
            || !self
                .mime
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"./+-".contains(&b))
            || self.status > 599
            || self.query_count > 100
            || self.network.len() > 256
            || self.redirects.len() > 9
            || self.coverage.len() > 12
            || self.findings.len() > 128
            || self.warnings.len() > 12
            || self
                .warnings
                .iter()
                .any(|w| !allowed(w, "event_limit dom_limit address_limit"))
        {
            return Err(invalid);
        }
        if !allowed(
            &self.file,
            " xpi crx exe msi dmg pkg zip 7z tar gz apk pdf deb rpm bat ps1 sh jar iso",
        ) || self
            .qr
            .as_ref()
            .is_some_and(|qr| qr.hosts.len() > 8 || qr.hosts.iter().any(|h| !valid_host(h)))
            || self.catalog.as_ref().is_some_and(|catalog| {
                catalog.version.len() > 64
                    || !catalog
                        .version
                        .bytes()
                        .all(|b| b.is_ascii_digit() || b".-".contains(&b))
            })
        {
            return Err(invalid);
        }
        for finding in &self.findings {
            if !allowed(
                &finding.category,
                "Address Impersonation Network Reputation Redirect Disclosure Phishing Deception Downloads",
            ) || !allowed(&finding.level, "green yellow red")
                || !allowed(&finding.confidence, "low medium high")
                || !allowed(
                    &finding.code,
                    "invalid scheme credentials private_host blocklist expected_host port shortener idn nested_encoding path_encoding control parameters redirect disclosure wrapped_target file_candidate network phishing impersonation deception downloads address asset_candidate secret_reuse identifier route_unverified expected_object qr_mismatch catalog_mismatch command download_attempt sensitive_input form_target late_change repository blocked_request timeout reputation",
                )
                || finding.events.len() > 256
                || finding
                    .events
                    .iter()
                    .any(|id| !self.network.iter().any(|event| event.id == *id))
            {
                return Err(invalid);
            }
        }
        for item in &self.coverage {
            if !allowed(
                &item.stage,
                "local network page route catalog repository qr",
            ) || !allowed(&item.state, "complete partial blocked unavailable skipped")
                || !allowed(
                    &item.reason,
                    " event_limit dom_limit request_limit interrupted route_unverified file_limit unavailable rate_limit timeout address_limit no_capture no_code invalid_response limit",
                )
            {
                return Err(invalid);
            }
        }
        for (i, event) in self.network.iter().enumerate() {
            if event.id as usize != i + 1
                || !valid_host(&event.host)
                || event.status > 599
                || !allowed(
                    &event.r#type,
                    "mainFrame subFrame script stylesheet image font media object xhr ping cspReport webSocket other prefetch worker serviceWorker",
                )
                || !allowed(
                    &event.method,
                    "GET HEAD POST PUT DELETE OPTIONS PATCH OTHER",
                )
                || !allowed(
                    &event.transport,
                    "unknown pending allowed sent response completed failed redirected blocked_pre_send",
                )
                || !allowed(
                    &event.reason,
                    " policy route_unverified secret_reuse identifier asset_candidate cancelled request_limit redirect_limit method resource blocked_host local_warning private_address dns",
                )
                || (event.blocked
                    && (event.reason.is_empty() || event.transport != "blocked_pre_send"))
                || !allowed(&event.relation, "same_origin same_site cross_site unknown")
                || !allowed(&event.initiator, "unknown document")
                || !allowed(&event.source, " unknown query fragment")
                || !allowed(&event.field, " path query")
                || !allowed(&event.r#match, " exact")
                || event.error.len() > 64
                || (!event.error.is_empty()
                    && event.error != "unknown"
                    && !(event.error.starts_with("net::ERR_")
                        && event.error[9..]
                            .bytes()
                            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')))
            {
                return Err(invalid);
            }
        }
        if self.redirects.iter().any(|r| {
            !valid_host(&r.host)
                || !allowed(&r.kind, "http navigation")
                || r.status > 599
                || !self
                    .network
                    .iter()
                    .any(|e| e.id == r.id && e.host == r.host && e.blocked == r.blocked)
        }) {
            return Err(invalid);
        }
        if self.page.as_ref().is_some_and(|page| {
            page.action_hosts.len() > 100
                || page.action_hosts.iter().any(|h| !valid_host(h))
                || page.snapshots.len() > 4
                || page.actions.len() > 256 || page.actions.iter().any(|a| {
                !valid_host(&a.host)
                    || !valid_host(&a.target)
                    || !allowed(&a.role, "file browser wrapper navigation readme")
                    || !allowed(
                        &a.file,
                        " xpi crx exe msi dmg pkg zip 7z tar gz apk pdf deb rpm bat ps1 sh jar iso",
                    )
            })
        }) {
            return Err(invalid);
        }
        Ok(())
    }
}

pub(crate) fn decode_qr(png: &str) -> Result<Vec<String>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let invalid = || Error::Invalid("Invalid QR capture");
    if png.len() > 1_900_000 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(png).map_err(|_| invalid())?;
    let reader =
        image::ImageReader::with_format(std::io::Cursor::new(&bytes), image::ImageFormat::Png);
    let (width, height) = reader.into_dimensions().map_err(|_| invalid())?;
    if width > 2048 || height > 2048 || width == 0 || height == 0 {
        return Err(invalid());
    }
    let pixels = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .map_err(|_| invalid())?
        .to_luma8();
    let mut decoder = quircs::Quirc::default();
    Ok(decoder
        .identify(width as usize, height as usize, &pixels)
        .take(8)
        .filter_map(|code| code.ok()?.decode().ok())
        .filter_map(|data| String::from_utf8(data.payload).ok())
        .filter(|text| text.len() <= 4096 && text.starts_with("https://"))
        .collect())
}
