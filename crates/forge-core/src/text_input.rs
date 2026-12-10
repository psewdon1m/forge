use std::borrow::Cow;

use encoding_rs::{UTF_16BE, UTF_16LE, WINDOWS_1251};

use crate::AssetFormat;

pub(crate) const MAX_DOCUMENT_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const CP1251: &str = "Windows-1251";

pub(crate) fn legacy_format(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Txt | AssetFormat::Md | AssetFormat::Csv | AssetFormat::Tsv
    )
}

pub(crate) fn decode(bytes: &[u8], allow_legacy: bool) -> Option<(Cow<'_, str>, &'static str)> {
    for (bom, label, encoding) in [
        ([0xff, 0xfe], "UTF-16 LE", UTF_16LE),
        ([0xfe, 0xff], "UTF-16 BE", UTF_16BE),
    ] {
        if let Some(body) = bytes.strip_prefix(&bom) {
            return Some((
                encoding.decode_without_bom_handling_and_without_replacement(body)?,
                label,
            ));
        }
    }
    if let Some(body) = bytes.strip_prefix(b"\xef\xbb\xbf") {
        return Some((std::str::from_utf8(body).ok()?.into(), "UTF-8 BOM"));
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some((text.into(), "UTF-8"));
    }
    if !allow_legacy {
        return None;
    }
    let text = WINDOWS_1251.decode_without_bom_handling_and_without_replacement(bytes)?;
    if text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))
    {
        return None;
    }
    // Legacy bytes have no encoding marker. A Cyrillic word supplies evidence beyond a
    // single accented byte, while the caller restricts this fallback to literal text formats.
    let cyrillic_letter = |ch: char| ('\u{0400}'..='\u{045F}').contains(&ch);
    text.split(|ch| !cyrillic_letter(ch))
        .any(|word| {
            word.chars().count() >= 3
                && word.contains(|ch| "АЕЁИОУЫЭЮЯаеёиоуыэюяІіЇїЄє".contains(ch))
        })
        .then_some((text, CP1251))
}

pub(crate) fn stage_literal(
    bytes: &[u8],
    format: AssetFormat,
    error: crate::Error,
) -> crate::Result<Option<Vec<u8>>> {
    let (text, encoding) = decode(bytes, legacy_format(format)).ok_or(error)?;
    Ok((encoding == CP1251).then(|| text.into_owned().into_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_legacy_cyrillic_only_with_evidence_and_without_controls() {
        let legacy = b"\xcf\xf0\xe8\xe2\xe5\xf2 <b>\r\n";
        assert_eq!(
            decode(legacy, true),
            Some(("Привет <b>\r\n".into(), CP1251))
        );
        assert_eq!(decode(legacy, false), None);
        assert_eq!(decode(b"caf\xe9", true), None);
        assert_eq!(decode(b"\xcf\xf0\xe8\0\xe2\xe5\xf2", true), None);
        assert_eq!(decode(b"\xcf\xf0\xe8\x98\xe2\xe5\xf2", true), None);
        assert_eq!(decode(b"\xef\xbb\xbf\xcf\xf0\xe8\xe2\xe5\xf2", true), None);
        assert_eq!(decode(b"\xff\xfe\x10", true), None);
        assert_eq!(
            decode("Привет".as_bytes(), true),
            Some(("Привет".into(), "UTF-8"))
        );
        assert_eq!(
            decode(b"\xfe\xff\x04\x1f\x04\x40", true),
            Some(("Пр".into(), "UTF-16 BE"))
        );
    }
}
