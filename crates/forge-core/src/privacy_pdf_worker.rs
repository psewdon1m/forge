use std::{
    ffi::OsString,
    io::{self, Read},
    iter::Iterator,
};

use flate2::{Decompress, FlushDecompress, Status};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const ARGUMENT: &str = "--verify-privacy-pdf";
const PROFILE: &str = "forge.privacy.rgb8-image-pdf.v1";
const MAX_PLAN_BYTES: usize = 32 * 1024;
const MAX_PDF_BYTES: usize = 128 * 1024 * 1024;
const MAX_PAGES: usize = 128;
const MAX_PAGE_PIXELS: u64 = 20_000_000;
const MAX_PAGE_MPT: u32 = 14_400_000;
const MAX_DECODED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    width_mpt: u32,
    height_mpt: u32,
    width: u32,
    height: u32,
    pixel_sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifiedPdf<'a> {
    profile: &'static str,
    bytes: usize,
    sha256: String,
    pages: &'a [Page],
}

fn invalid(code: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, code)
}

fn malformed() -> io::Error {
    invalid("OUTPUT_STRUCTURE_INVALID")
}

fn mismatch() -> io::Error {
    invalid("OUTPUT_CONTENT_MISMATCH")
}

pub fn run(mut arguments: impl Iterator<Item = OsString>) -> io::Result<()> {
    if arguments.next().is_some() {
        return Err(invalid("INVALID_VERIFIER_ARGUMENTS"));
    }
    let mut input = io::stdin().lock();
    let mut length = [0; 4];
    input.read_exact(&mut length)?;
    let length = u32::from_be_bytes(length) as usize;
    if length > MAX_PLAN_BYTES {
        return Err(invalid("RESOURCE_BUDGET_EXCEEDED"));
    }
    let mut plan = vec![0; length];
    input.read_exact(&mut plan)?;
    let pages: Vec<Page> =
        serde_json::from_slice(&plan).map_err(|_| invalid("INVALID_VERIFIER_PLAN"))?;
    validate_plan(&pages)?;
    let mut pdf = Vec::new();
    input.take(MAX_PDF_BYTES as u64 + 1).read_to_end(&mut pdf)?;
    let verified = verify(&pdf, &pages)?;
    serde_json::to_writer(io::stdout().lock(), &verified).map_err(io::Error::other)
}

fn validate_plan(pages: &[Page]) -> io::Result<()> {
    if pages.is_empty() || pages.len() > MAX_PAGES {
        return Err(invalid("INVALID_VERIFIER_PLAN"));
    }
    let mut raster_bytes = 0;
    for page in pages {
        let pixels = u64::from(page.width) * u64::from(page.height);
        if pixels == 0
            || pixels > MAX_PAGE_PIXELS
            || !(1..=MAX_PAGE_MPT).contains(&page.width_mpt)
            || !(1..=MAX_PAGE_MPT).contains(&page.height_mpt)
            || page.pixel_sha256.len() != 64
            || !page
                .pixel_sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(invalid("INVALID_VERIFIER_PLAN"));
        }
        raster_bytes += pixels * 3;
    }
    if raster_bytes > MAX_DECODED_BYTES {
        return Err(invalid("RESOURCE_BUDGET_EXCEEDED"));
    }
    Ok(())
}

fn compressed_pixel_digest(bytes: &[u8], expected: u64) -> io::Result<String> {
    let mut decoder = Decompress::new(true);
    let mut digest = Sha256::new();
    let mut output = [0_u8; 32 * 1024];
    loop {
        let (before_in, before_out) = (decoder.total_in(), decoder.total_out());
        let status = decoder
            .decompress(
                &bytes[before_in as usize..],
                &mut output,
                FlushDecompress::None,
            )
            .map_err(|_| malformed())?;
        if decoder.total_out() > expected {
            return Err(mismatch());
        }
        digest.update(&output[..(decoder.total_out() - before_out) as usize]);
        if status == Status::StreamEnd {
            if decoder.total_in() != bytes.len() as u64 || decoder.total_out() != expected {
                return Err(mismatch());
            }
            return Ok(format!("{:x}", digest.finalize()));
        }
        if (decoder.total_in(), decoder.total_out()) == (before_in, before_out) {
            return Err(malformed());
        }
    }
}

// This profile has a fixed canonical grammar. Walking its grammar from byte 0,
// then checking every xref entry, rejects unreferenced objects and other revisions.
struct Reader<'a> {
    file_size: usize,
    rest: &'a [u8],
    offsets: Vec<usize>,
}

impl<'a> Reader<'a> {
    fn literal(&mut self, prefix: impl AsRef<[u8]>) -> io::Result<()> {
        self.rest = self
            .rest
            .strip_prefix(prefix.as_ref())
            .ok_or_else(malformed)?;
        Ok(())
    }

    fn number(&mut self) -> io::Result<u32> {
        let start = self.rest;
        let mut value = 0u32;
        for &digit in start.iter().take_while(|digit| digit.is_ascii_digit()) {
            value = value
                .checked_mul(10)
                .and_then(|value| value.checked_add(u32::from(digit - b'0')))
                .ok_or_else(malformed)?;
            self.rest = &self.rest[1..];
        }
        let digits = start.len() - self.rest.len();
        if digits == 0 || digits > 1 && start[0] == b'0' {
            return Err(malformed());
        }
        Ok(value)
    }

    fn points(&mut self) -> io::Result<(u32, &'a [u8])> {
        let start = self.rest;
        let integer = self.number()?;
        let mut fraction = 0;
        if self.rest.starts_with(b".") {
            self.literal(b".")?;
            let mut place = 100;
            let mut last = 0;
            for &digit in self.rest.iter().take_while(|digit| digit.is_ascii_digit()) {
                if place == 0 {
                    return Err(malformed());
                }
                last = digit - b'0';
                fraction += u32::from(last) * place;
                place /= 10;
                self.rest = &self.rest[1..];
            }
            if last == 0 {
                return Err(malformed());
            }
        }
        let milli = integer
            .checked_mul(1_000)
            .and_then(|value| value.checked_add(fraction))
            .ok_or_else(malformed)?;
        Ok((milli, &start[..start.len() - self.rest.len()]))
    }

    fn offset(&self) -> usize {
        self.file_size - self.rest.len()
    }

    fn object(&mut self) -> io::Result<()> {
        self.offsets.push(self.offset());
        self.literal(format!("{} 0 obj\n", self.offsets.len()))
    }

    fn stream(&mut self, len: u32) -> io::Result<&'a [u8]> {
        self.literal(b" >>\nstream\n")?;
        let (payload, rest) = self
            .rest
            .split_at_checked(len as usize)
            .ok_or_else(malformed)?;
        self.rest = rest;
        self.literal(b"\nendstream\nendobj\n")?;
        Ok(payload)
    }

    fn page(&mut self, expected: &Page) -> io::Result<()> {
        self.object()?;
        let image = self.offsets.len() + 1;
        self.literal(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ")?;
        let (width_mpt, width_pdf) = self.points()?;
        self.literal(b" ")?;
        let (height_mpt, height_pdf) = self.points()?;
        if (width_mpt, height_mpt) != (expected.width_mpt, expected.height_mpt) {
            return Err(mismatch());
        }
        self.literal(format!(
            "] /Resources << /XObject << /Im0 {image} 0 R >> >> /Contents {} 0 R >>\nendobj\n",
            image + 1
        ))?;

        self.object()?;
        self.literal(b"<< /Type /XObject /Subtype /Image /Width ")?;
        let width = self.number()?;
        self.literal(b" /Height ")?;
        let height = self.number()?;
        if (width, height) != (expected.width, expected.height) {
            return Err(mismatch());
        }
        self.literal(b" /ColorSpace /DeviceRGB /BitsPerComponent 8 ")?;
        let compressed = self.rest.starts_with(b"/Filter /FlateDecode ");
        if compressed {
            self.literal(b"/Filter /FlateDecode ")?;
        }
        self.literal(b"/Length ")?;
        let length = self.number()?;
        let expected_length = u64::from(width) * u64::from(height) * 3;
        if !compressed && u64::from(length) != expected_length {
            return Err(malformed());
        }
        let pixels = self.stream(length)?;
        let actual = if compressed {
            compressed_pixel_digest(pixels, expected_length)?
        } else {
            format!("{:x}", Sha256::digest(pixels))
        };
        if actual != expected.pixel_sha256 {
            return Err(mismatch());
        }

        self.object()?;
        self.literal(b"<< /Length ")?;
        let length = self.number()?;
        let commands = self.stream(length)?;
        let commands = commands
            .strip_prefix(b"q\n" as &[u8])
            .and_then(|bytes| bytes.strip_prefix(width_pdf))
            .and_then(|bytes| bytes.strip_prefix(b" 0 0 " as &[u8]))
            .and_then(|bytes| bytes.strip_prefix(height_pdf));
        if commands != Some(b" 0 0 cm\n/Im0 Do\nQ" as &[u8]) {
            return Err(malformed());
        }
        Ok(())
    }

    fn finish(mut self) -> io::Result<()> {
        let xref = self.offset();
        let count = self.offsets.len() + 1;
        self.literal(format!("xref\n0 {count}\n0000000000 65535 f \n"))?;
        for offset in std::mem::take(&mut self.offsets) {
            self.literal(format!("{offset:010} 00000 n \n"))?;
        }
        self.literal(format!(
            "trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        ))?;
        if !self.rest.is_empty() {
            return Err(malformed());
        }
        Ok(())
    }
}

fn verify<'a>(bytes: &[u8], pages: &'a [Page]) -> io::Result<VerifiedPdf<'a>> {
    if bytes.len() > MAX_PDF_BYTES {
        return Err(invalid("RESOURCE_BUDGET_EXCEEDED"));
    }
    let mut reader = Reader {
        file_size: bytes.len(),
        rest: bytes,
        offsets: Vec::new(),
    };
    reader.literal(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")?;
    reader.object()?;
    reader.literal(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")?;
    reader.object()?;
    reader.literal(format!("<< /Type /Pages /Count {} /Kids [", pages.len()))?;
    for index in 0..pages.len() {
        if index != 0 {
            reader.literal(b" ")?;
        }
        reader.literal(format!("{} 0 R", index * 3 + 3))?;
    }
    reader.literal(b"] >>\nendobj\n")?;
    for page in pages {
        reader.page(page)?;
    }
    reader.finish()?;
    Ok(VerifiedPdf {
        profile: PROFILE,
        bytes: bytes.len(),
        sha256: format!("{:x}", Sha256::digest(bytes)),
        pages,
    })
}
