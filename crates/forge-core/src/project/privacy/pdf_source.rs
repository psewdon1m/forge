use std::{
    collections::HashSet,
    fs::File,
    io::{self, Read, Write},
    process::Stdio,
    time::Duration,
};

use flate2::{Decompress, FlushDecompress, Status};
use lopdf::{DecompressError, Document, LoadOptions, Object, ObjectId, Stream};

use super::{budget::MAX_CANONICAL_PAGES, receipts::MAX_RASTER_BYTES};
use crate::{
    Error, Result,
    local_tool::{Scratch, ToolOutput, run_bounded},
};

const STREAM_BYTES: usize = 16 * 1024 * 1024;
const PAGE_CONTENT_BYTES: usize = 128 * 1024 * 1024;

pub(in crate::project) fn check(
    bytes: &[u8],
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<u32> {
    if bytes.len() as u64 > MAX_RASTER_BYTES {
        return Err(Error::Limit);
    }
    checkpoint()?;
    let scratch = Scratch::new("source.pdf", bytes)?;
    let worker = std::env::current_exe()?;
    let input = Stdio::from(File::open(&scratch.file)?);
    match run_bounded(
        &worker,
        &scratch.directory,
        &["--check-privacy-pdf-source"],
        input,
        (Duration::from_secs(12), 5),
        checkpoint,
    )? {
        ToolOutput::Complete(response) => match response.as_slice() {
            [b'P', a, b, c, d] => Ok(u32::from_be_bytes([*a, *b, *c, *d])),
            [b'L'] => Err(Error::Limit),
            [b'I'] => Err(Error::Link(
                "PRIVACY_PDF_SOURCE_UNREADABLE",
                "The PDF page tree or page contents could not be read completely",
            )),
            _ => Err(check_unavailable()),
        },
        ToolOutput::TimedOut | ToolOutput::OutputLimit => Err(Error::Limit),
        ToolOutput::Failed => Err(check_unavailable()),
    }
}

fn check_unavailable() -> Error {
    Error::Link(
        "PRIVACY_PDF_SOURCE_CHECK_UNAVAILABLE",
        "The independent PDF source check could not finish",
    )
}

enum Problem {
    Limit,
    Invalid,
}

impl From<lopdf::Error> for Problem {
    fn from(error: lopdf::Error) -> Self {
        match error {
            lopdf::Error::Decompress(
                DecompressError::MemoryLimitExceeded { .. }
                | DecompressError::TooManyFilters { .. },
            ) => Self::Limit,
            _ => Self::Invalid,
        }
    }
}

pub fn run(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut bytes = Vec::new();
    (&mut input)
        .take(MAX_RASTER_BYTES + 1)
        .read_to_end(&mut bytes)?;
    match inspect(&bytes) {
        Ok(pages) => {
            output.write_all(b"P")?;
            output.write_all(&pages.to_be_bytes())?;
        }
        Err(Problem::Limit) => output.write_all(b"L")?,
        Err(Problem::Invalid) => output.write_all(b"I")?,
    }
    output.flush()
}

fn inspect(bytes: &[u8]) -> std::result::Result<u32, Problem> {
    if bytes.len() as u64 > MAX_RASTER_BYTES {
        return Err(Problem::Limit);
    }
    let options = LoadOptions {
        strict: true,
        max_decompressed_size: Some(STREAM_BYTES),
        ..LoadOptions::default()
    };
    let document = Document::load_mem_with_options(bytes, options)?;
    if document.is_encrypted() {
        return Err(Problem::Invalid);
    }
    let tree = document
        .catalog()?
        .get_deref(b"Pages", &document)?
        .as_dict()?;
    let count = u32::try_from(tree.get_deref(b"Count", &document)?.as_i64()?)
        .map_err(|_| Problem::Invalid)?;
    if count > MAX_CANONICAL_PAGES {
        return Err(Problem::Limit);
    }
    let pages: Vec<_> = document
        .page_iter()
        .take(MAX_CANONICAL_PAGES as usize + 1)
        .collect();
    if count == 0 || pages.len() != count as usize {
        return Err(Problem::Invalid);
    }
    let mut seen = HashSet::new();
    let mut remaining = PAGE_CONTENT_BYTES;
    for page_id in pages {
        let page = document.get_dictionary(page_id)?;
        if !page.has(b"Contents") {
            continue;
        }
        let contents = page.get(b"Contents")?;
        match document.dereference(contents)?.1 {
            Object::Null => {}
            Object::Array(parts) => {
                for part in parts {
                    check_stream(&document, part, &mut seen, &mut remaining)?;
                }
            }
            Object::Stream(_) => check_stream(&document, contents, &mut seen, &mut remaining)?,
            _ => return Err(Problem::Invalid),
        }
    }
    Ok(count)
}

fn check_stream(
    document: &Document,
    object: &Object,
    seen: &mut HashSet<ObjectId>,
    remaining: &mut usize,
) -> std::result::Result<(), Problem> {
    let (id, object) = document.dereference(object)?;
    if id.is_some_and(|id| !seen.insert(id)) {
        return Ok(());
    }
    let stream = object.as_stream()?;
    let maximum = (*remaining).min(STREAM_BYTES);
    let decoded = check_decoding(stream, maximum)?;
    *remaining = remaining.checked_sub(decoded).ok_or(Problem::Limit)?;
    Ok(())
}

fn check_decoding(stream: &Stream, maximum: usize) -> std::result::Result<usize, Problem> {
    let length = if !stream.dict.has(b"Filter") {
        stream.content.len()
    } else if matches!(stream.filters()?.as_slice(), [b"FlateDecode" | b"Fl"]) {
        finish_zlib(&stream.content, maximum)?
    } else {
        stream.decompressed_content_with_limit(maximum)?.len()
    };
    if length > maximum {
        return Err(Problem::Limit);
    }
    Ok(length)
}

fn finish_zlib(input: &[u8], maximum: usize) -> std::result::Result<usize, Problem> {
    let mut decoder = Decompress::new(true);
    let mut output = [0; 32 * 1024];
    loop {
        let before = (decoder.total_in(), decoder.total_out());
        let status = decoder
            .decompress(
                &input[before.0 as usize..],
                &mut output,
                FlushDecompress::None,
            )
            .map_err(|_| Problem::Invalid)?;
        let after = (decoder.total_in(), decoder.total_out());
        if after.1 > maximum as u64 {
            return Err(Problem::Limit);
        }
        if status == Status::StreamEnd {
            return (after.0 == input.len() as u64)
                .then_some(after.1 as usize)
                .ok_or(Problem::Invalid);
        }
        if before == after {
            return Err(Problem::Invalid);
        }
    }
}
