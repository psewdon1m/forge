use flate2::Crc;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Kind {
    Jpeg,
    Png,
    Pdf,
    Zip,
    Pe,
}

#[derive(Default)]
pub(super) struct Layout {
    pub end: usize,
    pub quantization: Vec<(usize, usize)>,
    pub credentials: Vec<(usize, usize)>,
    pub revisions: Vec<PdfRevision>,
    pub signature: Option<(usize, usize)>,
}

pub(super) struct PdfRevision {
    pub xref: usize,
    pub end: usize,
    pub previous: Option<usize>,
}

fn take<const N: usize>(bytes: &[u8], offset: usize) -> Option<[u8; N]> {
    bytes.get(offset..offset.checked_add(N)?)?.try_into().ok()
}

fn le16(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(take(bytes, at)?) as usize)
}

fn le32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(take(bytes, at)?) as usize)
}

pub(super) fn kind(bytes: &[u8]) -> Option<Kind> {
    if bytes.starts_with(b"\xff\xd8\xff") {
        Some(Kind::Jpeg)
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(Kind::Png)
    } else if bytes.starts_with(b"%PDF-") {
        Some(Kind::Pdf)
    } else if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        Some(Kind::Zip)
    } else if bytes.starts_with(b"MZ") && bytes.get(le32(bytes, 60)?..)?.starts_with(b"PE\0\0") {
        Some(Kind::Pe)
    } else {
        None
    }
}

impl Kind {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Jpeg => "JPEG",
            Self::Png => "PNG",
            Self::Pdf => "PDF",
            Self::Zip => "ZIP",
            Self::Pe => "PE",
        }
    }

    pub(super) fn suffix(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Pdf => "pdf",
            Self::Zip => "zip",
            Self::Pe => "exe",
        }
    }

    pub(super) fn layout(self, bytes: &[u8]) -> Option<Layout> {
        match self {
            Self::Jpeg => jpeg(bytes),
            Self::Png => png(bytes),
            Self::Pdf => pdf(bytes),
            Self::Zip => zip(bytes),
            Self::Pe => pe(bytes),
        }
    }
}

fn jpeg(bytes: &[u8]) -> Option<Layout> {
    let mut layout = Layout::default();
    let mut offset = 2;
    let mut frame = false;
    let mut scan = false;
    let mut in_scan = false;
    for _ in 0..40_000 {
        if in_scan {
            offset += bytes.get(offset..)?.iter().position(|&byte| byte == 0xff)?;
        }
        if *bytes.get(offset)? != 0xff {
            return None;
        }
        let marker_start = offset;
        while bytes.get(offset) == Some(&0xff) {
            offset += 1;
        }
        let marker = *bytes.get(offset)?;
        offset += 1;
        if in_scan && (marker == 0 || (0xd0..=0xd7).contains(&marker)) {
            continue;
        }
        if marker == 0xd9 && frame && scan {
            layout.end = offset;
            return Some(layout);
        }
        if matches!(marker, 0 | 0xd0..=0xd9) {
            return None;
        }
        if marker == 1 {
            continue;
        }
        let length = u16::from_be_bytes(take(bytes, offset)?) as usize;
        if length < 2 {
            return None;
        }
        let data = bytes.get(offset + 2..offset + length)?;
        offset += length;
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            frame = data.len() >= 6;
        }
        if marker == 0xdb && data.len() >= 65 && layout.quantization.len() < 8 {
            layout
                .quantization
                .push((marker_start, offset - marker_start));
        }
        if marker == 0xeb
            && data.starts_with(b"JP")
            && layout.credentials.len() < 8
            && data.windows(16).any(|part| {
                part == b"\x63\x32\x70\x61\x00\x11\x00\x10\x80\x00\x00\xaa\x00\x38\x9b\x71"
            })
        {
            layout
                .credentials
                .push((marker_start, offset - marker_start));
        }
        in_scan = marker == 0xda;
        scan |= in_scan;
    }
    None
}

fn png(bytes: &[u8]) -> Option<Layout> {
    let mut layout = Layout::default();
    let mut offset = 8;
    let mut image_data = false;
    for index in 0..4096 {
        let size = u32::from_be_bytes(take(bytes, offset)?) as usize;
        let end = offset.checked_add(12)?.checked_add(size)?;
        let kind: [u8; 4] = take(bytes, offset + 4)?;
        if index == 0 && (kind != *b"IHDR" || size != 13) {
            return None;
        }
        let mut crc = Crc::new();
        crc.update(bytes.get(offset + 4..end - 4)?);
        if crc.sum() != u32::from_be_bytes(take(bytes, end - 4)?) {
            return None;
        }
        if kind == *b"IDAT" {
            image_data = true;
        }
        if kind == *b"caBX" && layout.credentials.len() < 8 {
            layout.credentials.push((offset, end - offset));
        }
        if kind == *b"IEND" {
            layout.end = end;
            return (size == 0 && image_data).then_some(layout);
        }
        offset = end;
    }
    None
}

fn decimal(bytes: &[u8]) -> Option<usize> {
    let bytes = bytes.trim_ascii_start();
    let count = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    if count == 0 || count > 10 {
        return None;
    }
    std::str::from_utf8(&bytes[..count]).ok()?.parse().ok()
}

fn pdf(bytes: &[u8]) -> Option<Layout> {
    let mut layout = Layout::default();
    let mut cursor = 0;
    let mut attempts = 0;
    for (index, window) in bytes.windows(5).enumerate() {
        if window != b"%%EOF" {
            continue;
        }
        attempts += 1;
        if attempts > 256 {
            return None;
        }
        let prefix = bytes.get(cursor.max(index.saturating_sub(64))..index)?;
        let Some(token) = prefix.windows(9).rposition(|word| word == b"startxref") else {
            continue;
        };
        let address = prefix[token + 9..].trim_ascii();
        if !address.iter().all(u8::is_ascii_digit) {
            continue;
        }
        let Some(xref) = decimal(address) else {
            continue;
        };
        let Some(target) = bytes.get(xref..index) else {
            continue;
        };
        let probe = &target[..target.len().min(4096)];
        let trailer = &target[target.len().saturating_sub(16 * 1024)..];
        let classical = probe
            .strip_prefix(b"xref")
            .filter(|suffix| suffix.first().is_some_and(u8::is_ascii_whitespace));
        let is_table = classical.is_some_and(|suffix| decimal(suffix).is_some())
            && trailer.windows(7).any(|word| word == b"trailer");
        let is_stream = decimal(probe).is_some()
            && probe.windows(3).any(|word| word == b"obj")
            && probe
                .windows(5)
                .position(|word| word == b"/Type")
                .is_some_and(|at| probe[at + 5..].trim_ascii_start().starts_with(b"/XRef"));
        if !is_table && !is_stream {
            continue;
        }
        if layout
            .revisions
            .iter()
            .any(|revision| revision.xref == xref)
        {
            continue;
        }
        let header = if is_table { trailer } else { probe };
        let previous = header
            .windows(5)
            .position(|word| word == b"/Prev")
            .and_then(|at| decimal(&header[at + 5..]))
            .filter(|&offset| offset < xref);
        let end = index + 5;
        layout.revisions.push(PdfRevision {
            xref,
            end,
            previous,
        });
        layout.end = end;
        cursor = end;
        if layout.revisions.len() >= 64 {
            return None;
        }
    }
    (layout.end > 0).then_some(layout)
}

fn zip(bytes: &[u8]) -> Option<Layout> {
    let start = bytes.len().saturating_sub(4 * 1024 * 1024 + 65_557);
    for (offset, word) in bytes.get(start..)?.windows(4).enumerate() {
        if word != b"PK\x05\x06" {
            continue;
        }
        let at = start + offset;
        let Some(header) = bytes.get(at..at + 22) else {
            continue;
        };
        let end = at + 22 + le16(header, 20)?;
        let directory = le32(header, 16)?;
        let size = le32(header, 12)?;
        if end > bytes.len() || directory.checked_add(size)? != at {
            continue;
        }
        if ::zip::ZipArchive::new(std::io::Cursor::new(&bytes[..end])).is_ok() {
            return Some(Layout {
                end,
                ..Layout::default()
            });
        }
    }
    None
}

fn pe(bytes: &[u8]) -> Option<Layout> {
    let header = le32(bytes, 60)?;
    let count = le16(bytes, header + 6)?;
    if count == 0 || count > 96 {
        return None;
    }
    let optional = header + 24;
    let size = le16(bytes, header + 20)?;
    let table = optional + size;
    let mut end = le32(bytes, optional + 60)?;
    if end < table + count * 40 || end > bytes.len() {
        return None;
    }
    for section in 0..count {
        let base = table + section * 40;
        let length = le32(bytes, base + 16)?;
        let position = le32(bytes, base + 20)?;
        if length > 0 {
            end = end.max(position.checked_add(length)?);
        }
    }
    let directory = match le16(bytes, optional)? {
        0x10b => 96,
        0x20b => 112,
        _ => return None,
    };
    let certificate = if size >= directory + 40 && le32(bytes, optional + directory - 4)? > 4 {
        let field = optional + directory + 32;
        let start = le32(bytes, field)?;
        let length = le32(bytes, field + 4)?;
        if length == 0 && start == 0 {
            None
        } else {
            if start < end || length < 8 || start.checked_add(length)? > bytes.len() {
                return None;
            }
            end = start + length;
            Some((start, length))
        }
    } else {
        None
    };
    (end <= bytes.len()).then_some(Layout {
        end,
        signature: certificate,
        ..Layout::default()
    })
}
