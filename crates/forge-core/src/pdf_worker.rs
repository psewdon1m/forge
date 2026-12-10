mod exposure;

pub use exposure::inspect_exposure;

use std::{
    io::{self, Read, Write},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use forge_core::{
    Error, Result,
    research::{MAX_PDF_BYTES, MAX_TEXT},
};
use lopdf::{DecompressError, Document, LoadOptions};

pub const ARGUMENT: &str = "--extract-research-pdf";
pub const CLEAN_ARGUMENT: &str = "--clean-metadata-pdf";
pub const CLEAN_FULL_ARGUMENT: &str = "--clean-metadata-pdf-full";
const MEMORY_LIMIT: usize = 256 * 1024 * 1024;
const STREAM_LIMIT: usize = 8 * 1024 * 1024;
const PAGE_LIMIT: usize = 256;
const DEADLINE: Duration = Duration::from_secs(8);
const TEXT: u8 = 0;
const EMPTY: u8 = 1;
const LIMIT: u8 = 2;
const INVALID: u8 = 3;

fn unavailable() -> Error {
    Error::Link("PDF_UNAVAILABLE", "The PDF text worker could not finish")
}

pub fn extract(input: &[u8]) -> Result<String> {
    extract_with_checkpoint(input, &mut || Ok(()))
}

pub fn extract_with_checkpoint(
    input: &[u8],
    checkpoint: &mut dyn FnMut() -> Result<()>,
) -> Result<String> {
    checkpoint()?;
    let executable = std::env::current_exe().map_err(|_| unavailable())?;
    let mut command = Command::new(&executable);
    command
        .arg(ARGUMENT)
        .current_dir(executable.parent().ok_or_else(unavailable)?)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    let start = Instant::now();
    let mut child = command.spawn().map_err(|_| unavailable())?;
    #[cfg(windows)]
    let _job = match launch_limits(&child) {
        Ok(job) => job,
        Err(error) => {
            stop(&mut child);
            return Err(error);
        }
    };

    // The child waits for EOF before it parses. Drain its output independently of input and exit.
    let mut stdin = child.stdin.take().expect("piped PDF stdin");
    let stdout = child.stdout.take().expect("piped PDF stdout");
    let response = thread::scope(|scope| -> Result<Vec<u8>> {
        let writer = scope.spawn(move || stdin.write_all(input));
        let reader = scope.spawn(move || {
            let mut bytes = Vec::new();
            stdout.take((MAX_TEXT + 2) as u64).read_to_end(&mut bytes)?;
            Ok::<_, io::Error>(bytes)
        });
        wait(&mut child, start, checkpoint)?;
        writer
            .join()
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?;
        reader
            .join()
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())
    })?;
    match response.as_slice() {
        [TEXT, body @ ..] if !body.is_empty() && body.len() <= MAX_TEXT => {
            String::from_utf8(body.to_vec()).map_err(|_| unavailable())
        }
        [EMPTY] => Err(Error::Link(
            "NO_EXTRACTABLE_TEXT",
            "This PDF has no extractable text. Enter PDF text manually to retain the attachment.",
        )),
        [LIMIT] => Err(Error::Link(
            "PDF_LIMIT",
            "The PDF exceeds the text extraction limits. Enter PDF text manually or link a smaller file.",
        )),
        [INVALID] => Err(Error::Link(
            "PDF_UNREADABLE",
            "The PDF text layer could not be read. Enter PDF text manually to retain the attachment.",
        )),
        _ => Err(unavailable()),
    }
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn wait(
    child: &mut Child,
    start: Instant,
    checkpoint: &mut dyn FnMut() -> Result<()>,
) -> Result<()> {
    loop {
        if let Err(error) = checkpoint() {
            stop(child);
            return Err(error);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(unavailable()),
            Ok(None) if start.elapsed() < DEADLINE => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                stop(child);
                return Err(Error::Link(
                    "PDF_TIMEOUT",
                    "PDF text extraction timed out. Enter PDF text manually or link a smaller file.",
                ));
            }
            Err(_) => {
                stop(child);
                return Err(unavailable());
            }
        }
    }
}

#[cfg(windows)]
fn launch_limits(child: &Child) -> Result<std::os::windows::io::OwnedHandle> {
    use std::{
        mem::size_of_val,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr::null,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    // Assign the job before the first byte reaches the worker. Closing the last handle kills it.
    let raw = unsafe { CreateJobObjectW(null(), null()) };
    if raw.is_null() {
        return Err(unavailable());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.ProcessMemoryLimit = MEMORY_LIMIT;
    if unsafe {
        SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
    } {
        return Err(unavailable());
    }
    Ok(job)
}

pub(super) fn restrict_memory() -> io::Result<()> {
    #[cfg(unix)]
    {
        let limits = libc::rlimit {
            rlim_cur: MEMORY_LIMIT as libc::rlim_t,
            rlim_max: MEMORY_LIMIT as libc::rlim_t,
        };
        // This process has not read the document yet. Only its own address-space limit changes.
        if unsafe { libc::setrlimit(libc::RLIMIT_AS, &raw const limits) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

pub fn run() -> io::Result<()> {
    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)?;
    let mut output = io::stdout().lock();
    match read_text(&bytes) {
        Ok(text) => {
            output.write_all(&[TEXT])?;
            output.write_all(text.as_bytes())?;
        }
        Err(code) => output.write_all(&[code])?,
    }
    output.flush()
}

fn classify(error: lopdf::Error) -> u8 {
    match error {
        lopdf::Error::Decompress(
            DecompressError::MemoryLimitExceeded { .. } | DecompressError::TooManyFilters { .. },
        ) => LIMIT,
        _ => INVALID,
    }
}

fn read_text(bytes: &[u8]) -> std::result::Result<String, u8> {
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(LIMIT);
    }
    let options = LoadOptions {
        strict: true,
        max_decompressed_size: Some(STREAM_LIMIT),
        ..LoadOptions::default()
    };
    let document = Document::load_mem_with_options(bytes, options).map_err(classify)?;
    if document.is_encrypted() {
        return Err(INVALID);
    }
    let pages = document.page_iter().take(PAGE_LIMIT + 1).count();
    if pages > PAGE_LIMIT {
        return Err(LIMIT);
    }
    let mut text = String::new();
    for number in 1..=pages as u32 {
        let mut page = document
            .extract_text_with_limit(&[number], STREAM_LIMIT)
            .map_err(classify)?;
        page.retain(|ch| !ch.is_control() || matches!(ch, '\r' | '\n' | '\t'));
        let page = page.trim();
        if page.is_empty() {
            continue;
        }
        let needs_separator = !text.is_empty();
        if text.len() + page.len() + usize::from(needs_separator) > MAX_TEXT {
            return Err(LIMIT);
        }
        if needs_separator {
            text.push('\n');
        }
        text.push_str(page);
    }
    if text.is_empty() {
        Err(EMPTY)
    } else {
        Ok(text)
    }
}

pub const METADATA_ARGUMENT: &str = "--inspect-pdf-metadata";

pub fn inspect_structure() -> io::Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use lopdf::Object;
    use serde_json::{Value, json};
    use std::collections::{BTreeMap, BTreeSet};

    const OBJECT_LIMIT: usize = 256;
    const PAGE_LIMIT: usize = 32;
    const LINK_LIMIT: usize = 16;
    const ANCESTOR_LIMIT: usize = 32;
    const ATTACHMENT_SEARCH_LIMIT: usize = 20_000;
    const ATTACHMENT_COUNT_LIMIT: usize = 24;
    const TOTAL_ATTACHMENTS: usize = 2 * 1024 * 1024;
    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(io::Error::other("PDF structure length limit"));
    }
    let document = match Document::load_mem_with_options(
        &bytes,
        LoadOptions {
            strict: true,
            max_decompressed_size: Some(STREAM_LIMIT),
            ..LoadOptions::default()
        },
    ) {
        Ok(document) => document,
        Err(error) => {
            let failure = if classify(error) == LIMIT {
                "pdf_parser_limit"
            } else {
                "pdf_parse_failed"
            };
            return serde_json::to_writer(io::stdout().lock(), &json!({
                "facts": [], "encrypted": false, "failure": failure, "issues": [], "attachments": [],
            })).map_err(io::Error::other);
        }
    };
    let mut facts = vec![
        ("PDF version", json!(document.version)),
        ("Objects", json!(document.objects.len())),
    ];
    if document.is_encrypted() {
        return serde_json::to_writer(
            io::stdout().lock(),
            &json!({
                "facts": facts, "encrypted": true, "issues": [], "attachments": []
            }),
        )
        .map_err(io::Error::other);
    }
    let object_index: Vec<_> = document
        .objects
        .iter()
        .take(OBJECT_LIMIT)
        .map(|(&(number, generation), object)| {
            let declared = object
                .as_dict()
                .ok()
                .and_then(|dictionary| dictionary.get(b"Type").ok())
                .and_then(|value| value.as_name().ok())
                .map(|name| String::from_utf8_lossy(&name[..name.len().min(80)]).into_owned());
            let kind = match object {
                Object::Stream(_) => "stream",
                Object::Dictionary(_) => "dictionary",
                Object::Array(_) => "array",
                Object::Reference(_) => "reference",
                _ => "scalar",
            };
            json!({"number": number, "generation": generation, "kind": kind, "type": declared})
        })
        .collect();
    facts.push(("Object index", json!(object_index)));
    let page_ids: Vec<_> = document.page_iter().take(PAGE_LIMIT + 1).collect();
    let mut issues = BTreeSet::new();
    if document.objects.len() > OBJECT_LIMIT {
        issues.insert("pdf_object_index_limit");
    }
    if page_ids.len() > PAGE_LIMIT {
        issues.insert("pdf_page_index_limit");
    }
    if document.objects.len() > ATTACHMENT_SEARCH_LIMIT {
        issues.insert("pdf_attachment_search_limit");
    }
    let mut pages = Vec::new();
    for (index, &page) in page_ids.iter().take(PAGE_LIMIT).enumerate() {
        let mut boxes = BTreeMap::new();
        let mut ancestor = Some(page);
        let mut visited = BTreeSet::new();
        while let Some(id) = ancestor {
            if !visited.insert(id) {
                issues.insert("pdf_page_tree_cycle");
                break;
            }
            if visited.len() > ANCESTOR_LIMIT {
                issues.insert("pdf_page_ancestor_limit");
                break;
            }
            let Some(dictionary) = document
                .get_object(id)
                .ok()
                .and_then(|object| object.as_dict().ok())
            else {
                issues.insert("pdf_page_parent_unreadable");
                break;
            };
            for name in ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"] {
                if boxes.contains_key(name) {
                    continue;
                }
                if let Ok(values) = dictionary
                    .get(name.as_bytes())
                    .and_then(|value| document.dereference(value))
                    .and_then(|(_, value)| value.as_array())
                    && values.len() == 4
                {
                    let coordinates = values
                        .iter()
                        .map(|value| value.as_float().ok())
                        .collect::<Option<Vec<_>>>();
                    if let Some(coordinates) = coordinates
                        .filter(|coordinates| coordinates.iter().all(|number| number.is_finite()))
                    {
                        boxes.insert(name, coordinates);
                    }
                }
            }
            ancestor = dictionary
                .get(b"Parent")
                .and_then(Object::as_reference)
                .ok();
        }
        let mut links: Vec<_> = document
            .get_page_annotations(page)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|annotation| {
                if annotation.get(b"Subtype").and_then(Object::as_name).ok()? != b"Link" {
                    return None;
                }
                let action = annotation
                    .get(b"A")
                    .and_then(|value| document.dereference(value))
                    .and_then(|(_, value)| value.as_dict())
                    .ok()?;
                let uri = action.get(b"URI").and_then(Object::as_str).ok()?;
                Some(bounded_pdf_text(uri))
            })
            .take(LINK_LIMIT + 1)
            .collect();
        if links.len() > LINK_LIMIT {
            issues.insert("pdf_page_annotation_limit");
            links.truncate(LINK_LIMIT);
        }
        pages.push(json!({"page": index + 1, "boxes": boxes, "links": links}));
    }
    facts.push(("Pages inspected", json!(pages)));
    let mut remaining = TOTAL_ATTACHMENTS;
    let mut attachments: Vec<Value> = Vec::new();
    for object in document.objects.values().take(ATTACHMENT_SEARCH_LIMIT) {
        let Ok(dictionary) = object.as_dict() else {
            continue;
        };
        let Ok(files) = dictionary
            .get(b"EF")
            .and_then(|value| document.dereference(value))
            .and_then(|(_, value)| value.as_dict())
        else {
            continue;
        };
        if attachments.len() >= ATTACHMENT_COUNT_LIMIT {
            issues.insert("pdf_attachment_count_limit");
            break;
        }
        let name = [b"UF".as_slice(), b"F"]
            .into_iter()
            .find_map(|key| dictionary.get(key).and_then(Object::as_str).ok())
            .map(bounded_pdf_text)
            .unwrap_or_else(|| "embedded.bin".into());
        let stream = [b"UF".as_slice(), b"F"].into_iter().find_map(|key| {
            files
                .get(key)
                .and_then(|value| document.dereference(value))
                .and_then(|(_, value)| value.as_stream())
                .ok()
        });
        match structure_attachment(stream, remaining) {
            Ok(data) => {
                remaining -= data.len();
                attachments.push(
                    json!({"name": name, "bytes": data.len(), "data": STANDARD.encode(data)}),
                );
            }
            Err(reason) => {
                issues.insert(reason);
                attachments
                    .push(json!({"name": name, "bytes": null, "data": null, "reason": reason}));
            }
        }
    }
    serde_json::to_writer(
        io::stdout().lock(),
        &json!({
            "facts": facts, "encrypted": false, "issues": issues, "attachments": attachments,
        }),
    )
    .map_err(io::Error::other)
}

fn structure_attachment(
    stream: Option<&lopdf::Stream>,
    remaining: usize,
) -> std::result::Result<Vec<u8>, &'static str> {
    let stream = stream.ok_or("pdf_attachment_unreadable")?;
    if stream.dict.has(b"Filter") {
        if remaining == 0 {
            return Err("pdf_attachment_byte_limit");
        }
        return stream
            .decompressed_content_with_limit(remaining)
            .map_err(|error| match error {
                lopdf::Error::Decompress(DecompressError::MemoryLimitExceeded { .. }) => {
                    "pdf_attachment_byte_limit"
                }
                lopdf::Error::Decompress(DecompressError::TooManyFilters { .. }) => {
                    "pdf_attachment_filter_limit"
                }
                _ => "pdf_attachment_unreadable",
            });
    }
    if stream.content.len() > remaining {
        return Err("pdf_attachment_byte_limit");
    }
    Ok(stream.content.clone())
}

fn bounded_pdf_text(bytes: &[u8]) -> String {
    if let Some(unicode) = bytes.strip_prefix(b"\xfe\xff") {
        String::from_utf16_lossy(
            &unicode
                .chunks_exact(2)
                .take(256)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>(),
        )
    } else {
        String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).into_owned()
    }
}

fn has_only_raster_pages(document: &Document) -> bool {
    use lopdf::{ObjectId, content::Content};

    fn raster_page(document: &Document, page_id: ObjectId) -> Option<()> {
        let page = document.get_object(page_id).ok()?.as_dict().ok()?;
        if page.iter().any(|(key, _)| {
            !matches!(
                key.as_slice(),
                b"Type" | b"Parent" | b"Resources" | b"MediaBox" | b"Annots" | b"Contents"
            )
        }) || page
            .get(b"Annots")
            .is_ok_and(|value| !value.as_array().is_ok_and(Vec::is_empty))
        {
            return None;
        }
        let resolve = |object| document.dereference(object).ok().map(|(_, value)| value);
        let resources = resolve(page.get(b"Resources").ok()?)?.as_dict().ok()?;
        for (key, value) in resources.iter() {
            if key.as_slice() != b"XObject"
                && (!matches!(key.as_slice(), b"Font" | b"ExtGState")
                    || !resolve(value)?.as_dict().ok()?.is_empty())
            {
                return None;
            }
        }
        let images = resolve(resources.get(b"XObject").ok()?)?.as_dict().ok()?;
        let (name, reference) = images.iter().next()?;
        let image = &resolve(reference)?.as_stream().ok()?.dict;
        if images.len() != 1
            || image.get(b"Subtype").ok()?.as_name().ok()? != b"Image"
            || image.iter().any(|(key, _)| {
                !matches!(
                    key.as_slice(),
                    b"Type"
                        | b"Subtype"
                        | b"Width"
                        | b"Height"
                        | b"BitsPerComponent"
                        | b"ColorSpace"
                        | b"Filter"
                        | b"Length"
                )
            })
            || image.get(b"ColorSpace").ok()?.as_name().ok()? != b"DeviceRGB"
        {
            return None;
        }
        let commands = document.get_page_contents(page_id);
        let [stream] = commands.as_slice() else {
            return None;
        };
        let stream = document.get_object(*stream).ok()?.as_stream().ok()?;
        if stream.content.len() > 4096 {
            return None;
        }
        let bytes = stream.get_plain_content().ok()?;
        let operations = Content::decode(&bytes).ok()?.operations;
        let mut paints = 0;
        for op in operations {
            match op.operator.as_str() {
                "q" | "Q" | "cm" => continue,
                "Do" if op.operands.len() == 1 && op.operands[0].as_name().ok()? == name => {
                    paints += 1
                }
                _ => return None,
            }
        }
        (paints == 1).then_some(())
    }

    let Ok(catalog) = document.catalog() else {
        return false;
    };
    let pages = document.get_pages();
    !pages.is_empty()
        && catalog
            .iter()
            .all(|(key, _)| matches!(key.as_slice(), b"Type" | b"Pages"))
        && pages
            .values()
            .all(|&id| raster_page(document, id).is_some())
}

pub fn clean_metadata(full: bool) -> io::Result<()> {
    use lopdf::{Dictionary, Object};

    fn clean_dict(
        dictionary: &mut Dictionary,
        count: &mut u32,
        depth: usize,
        full: bool,
    ) -> io::Result<()> {
        let kind = dictionary
            .get(b"Type")
            .and_then(Object::as_name)
            .unwrap_or_default();
        let annotation = kind == b"Annot" || dictionary.has(b"Rect") && dictionary.has(b"Subtype");
        let catalog = kind == b"Catalog";
        let file_attachment = annotation
            && dictionary
                .get(b"Subtype")
                .and_then(Object::as_name)
                .is_ok_and(|name| name == b"FileAttachment");
        let signed = dictionary
            .get(b"FT")
            .and_then(Object::as_name)
            .is_ok_and(|name| name == b"Sig");
        for key in [
            "Metadata",
            "PieceInfo",
            "LastModified",
            "Perms",
            "DSS",
            "AF",
            "EF",
            "EmbeddedFiles",
            "Thumb",
        ] {
            *count += u32::from(dictionary.remove(key.as_bytes()).is_some());
        }
        if catalog {
            *count += u32::from(dictionary.remove(b"Info").is_some());
        }
        if file_attachment {
            *count += u32::from(dictionary.remove(b"FS").is_some());
        }
        if full && catalog {
            for key in [
                "Collection",
                "Lang",
                "PageLabels",
                "Outlines",
                "ViewerPreferences",
                "StructTreeRoot",
                "MarkInfo",
            ] {
                *count += u32::from(dictionary.remove(key.as_bytes()).is_some());
            }
        }
        if annotation {
            for key in ["T", "M", "CreationDate", "Subj", "NM"] {
                *count += u32::from(dictionary.remove(key.as_bytes()).is_some());
            }
        }
        if signed {
            *count += u32::from(dictionary.remove(b"V").is_some());
        }
        for (_, entry) in dictionary.iter_mut() {
            clean_object(entry, count, depth + 1, full)?;
        }
        Ok(())
    }

    fn clean_object(
        object: &mut Object,
        count: &mut u32,
        depth: usize,
        full: bool,
    ) -> io::Result<()> {
        if depth >= 80 {
            return Err(io::Error::other("PDF object nesting limit"));
        }
        match object {
            Object::Stream(stream)
                if stream
                    .dict
                    .get(b"Type")
                    .and_then(Object::as_name)
                    .is_ok_and(|kind| kind == b"EmbeddedFile") =>
            {
                *object = Object::Null;
                *count += 1;
            }
            Object::Dictionary(dictionary) => clean_dict(dictionary, count, depth, full)?,
            Object::Stream(stream) => clean_dict(&mut stream.dict, count, depth, full)?,
            Object::Array(entries) => {
                for entry in entries {
                    clean_object(entry, count, depth + 1, full)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(io::Error::other("PDF length limit"));
    }
    let mut document = Document::load_mem_with_options(
        &bytes,
        LoadOptions {
            strict: true,
            max_decompressed_size: Some(STREAM_LIMIT),
            ..LoadOptions::default()
        },
    )
    .map_err(io::Error::other)?;
    if document.is_encrypted() || document.page_iter().next().is_none() {
        return Err(io::Error::other("The PDF cannot be cleaned"));
    }
    if document.objects.values().any(|object| {
        let dictionary = match object {
            Object::Dictionary(dictionary) => dictionary,
            Object::Stream(stream) => &stream.dict,
            _ => return false,
        };
        dictionary.has(b"OCProperties")
            || dictionary
                .get(b"Subtype")
                .and_then(Object::as_name)
                .is_ok_and(|name| name == b"Form")
    }) {
        return Err(io::Error::other("This PDF requires visible-page rendering"));
    }
    let mut count = 0;
    for key in ["Info", "ID", "Prev", "XRefStm"] {
        count += u32::from(document.trailer.remove(key.as_bytes()).is_some());
    }
    for object in document.objects.values_mut() {
        clean_object(object, &mut count, 0, full)?;
    }
    let pruned = document.prune_objects().len();
    count = count.saturating_add(u32::try_from(pruned).unwrap_or(u32::MAX));
    if !has_only_raster_pages(&document) {
        return Err(io::Error::other(
            "PDF output must contain only rendered pages",
        ));
    }
    document.renumber_objects();
    let mut out = io::stdout().lock();
    out.write_all(&count.to_le_bytes())?;
    document.save_to(&mut out)?;
    out.flush()
}

pub fn inspect_metadata() -> io::Result<()> {
    restrict_memory()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(io::Error::other("PDF metadata length limit"));
    }
    let options = LoadOptions {
        strict: true,
        max_decompressed_size: Some(STREAM_LIMIT),
        ..LoadOptions::default()
    };
    let document = Document::load_mem_with_options(&bytes, options).map_err(io::Error::other)?;
    let pages: Vec<_> = document.page_iter().take(1025).collect();
    let mut fields = Vec::new();
    let mut add = |name: &str, value: String| fields.push((name.to_owned(), value));
    add("PDF version", document.version.clone());
    add(
        "Encryption",
        if document.is_encrypted() {
            "Encrypted"
        } else {
            "None"
        }
        .into(),
    );
    add(
        "Page count",
        if pages.len() > 1024 {
            "More than 1024".into()
        } else {
            pages.len().to_string()
        },
    );
    if let Ok(info) = document.trailer.get(b"Info").and_then(|info| {
        if let Ok(id) = info.as_reference() {
            document.get_object(id)?.as_dict()
        } else {
            info.as_dict()
        }
    }) {
        for (key, label) in [
            (b"Title".as_slice(), "Title"),
            (b"Author", "Author"),
            (b"Subject", "Subject"),
            (b"Keywords", "Keywords"),
            (b"Creator", "Creator"),
            (b"Producer", "Producer"),
            (b"CreationDate", "Embedded creation date"),
            (b"ModDate", "Embedded modification date"),
        ] {
            if let Ok(text) = info.get(key).and_then(lopdf::Object::as_str) {
                let text = if let Some(utf16) = text.strip_prefix(b"\xfe\xff") {
                    String::from_utf16_lossy(
                        &utf16
                            .chunks_exact(2)
                            .take(1024)
                            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                            .collect::<Vec<_>>(),
                    )
                } else {
                    String::from_utf8_lossy(&text[..text.len().min(4096)]).into_owned()
                };
                add(label, text);
            }
        }
    }
    if let Ok(encrypt) = document
        .trailer
        .get(b"Encrypt")
        .and_then(|value| document.dereference(value)?.1.as_dict())
        && let Ok(permissions) = encrypt.get(b"P").and_then(lopdf::Object::as_i64)
    {
        let restricted = [(2, "Print"), (3, "Modify"), (4, "Copy"), (5, "Annotate")]
            .into_iter()
            .filter_map(|(bit, label)| (permissions & (1 << bit) == 0).then_some(label));
        let revision = encrypt
            .get(b"R")
            .and_then(lopdf::Object::as_i64)
            .unwrap_or_default();
        let extra = [
            (8, "Fill forms"),
            (9, "Extract for accessibility"),
            (10, "Assemble"),
            (11, "Print at high quality"),
        ]
        .into_iter()
        .filter_map(|(bit, label)| {
            (revision >= 3 && permissions & (1 << bit) == 0).then_some(label)
        });
        let names: Vec<_> = restricted.chain(extra).collect();
        add(
            "Restricted operations",
            if names.is_empty() {
                "None declared".into()
            } else {
                names.join(", ")
            },
        );
    }
    let mut comments = 0;
    let mut attachments = std::collections::BTreeSet::new();
    let mut file_specs = 0;
    for object in document.objects.values().take(20_000) {
        let Ok(dict) = object.as_dict() else {
            continue;
        };
        let subtype = dict.get(b"Subtype").and_then(lopdf::Object::as_name);
        if subtype.is_ok_and(|name| {
            matches!(
                name,
                b"Text"
                    | b"FreeText"
                    | b"Popup"
                    | b"Highlight"
                    | b"Underline"
                    | b"StrikeOut"
                    | b"Squiggly"
                    | b"Stamp"
                    | b"Ink"
                    | b"Caret"
            )
        }) {
            comments += 1;
        }
        if dict.has(b"EF") {
            file_specs += 1;
            if let Some(name) = [b"UF".as_slice(), b"F"]
                .into_iter()
                .find_map(|key| dict.get(key).and_then(lopdf::Object::as_str).ok())
            {
                let name = if let Some(unicode) = name.strip_prefix(b"\xfe\xff") {
                    String::from_utf16_lossy(
                        &unicode
                            .chunks_exact(2)
                            .take(256)
                            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                            .collect::<Vec<_>>(),
                    )
                } else {
                    String::from_utf8_lossy(&name[..name.len().min(512)]).into_owned()
                };
                if attachments.len() < 32 {
                    attachments.insert(name);
                }
            }
        }
    }
    if comments > 0 {
        add("Comments", comments.to_string());
    }
    if file_specs > 0 {
        add("Embedded file specifications", file_specs.to_string());
        add(
            "Embedded files",
            attachments.into_iter().collect::<Vec<_>>().join("\n"),
        );
    }
    let mut sizes = std::collections::BTreeSet::new();
    let mut fonts = std::collections::BTreeSet::new();
    for &page in pages.iter().take(64) {
        let mut current = Some(page);
        for _ in 0..32 {
            let Some(id) = current else {
                break;
            };
            let Ok(dict) = document.get_object(id).and_then(lopdf::Object::as_dict) else {
                break;
            };
            if let Ok(boxes) = dict.get(b"MediaBox").and_then(lopdf::Object::as_array)
                && let [x0, y0, x1, y1] = boxes.as_slice()
            {
                let number = |value: &lopdf::Object| match value {
                    lopdf::Object::Integer(v) => Some(*v as f64),
                    lopdf::Object::Real(v) => Some(f64::from(*v)),
                    _ => None,
                };
                if let (Some(x0), Some(y0), Some(x1), Some(y1)) =
                    (number(x0), number(y0), number(x1), number(y1))
                    && x1 > x0
                    && y1 > y0
                {
                    sizes.insert(format!("{:.1} × {:.1} pt", x1 - x0, y1 - y0));
                }
                break;
            }
            current = dict
                .get(b"Parent")
                .and_then(lopdf::Object::as_reference)
                .ok();
        }
        if let Ok(page_fonts) = document.get_page_fonts(page) {
            for font in page_fonts.values().take(64) {
                if let Ok(name) = font.get(b"BaseFont").and_then(lopdf::Object::as_name) {
                    fonts.insert(String::from_utf8_lossy(&name[..name.len().min(96)]).into_owned());
                }
            }
        }
    }
    if !sizes.is_empty() {
        add(
            "Page sizes (first 64 pages)",
            sizes.into_iter().collect::<Vec<_>>().join(", "),
        );
    }
    if !fonts.is_empty() {
        add(
            "Fonts (first 64 pages)",
            fonts.into_iter().take(64).collect::<Vec<_>>().join(", "),
        );
    }
    let signatures = document
        .objects
        .values()
        .take(20_000)
        .filter(|item| {
            item.as_dict().is_ok_and(|dict| {
                dict.get(b"Type")
                    .and_then(lopdf::Object::as_name)
                    .is_ok_and(|name| name == b"Sig")
            })
        })
        .count();
    if signatures > 0 {
        add("Signature dictionaries", signatures.to_string());
    }
    serde_json::to_writer(io::stdout().lock(), &fields).map_err(io::Error::other)
}
