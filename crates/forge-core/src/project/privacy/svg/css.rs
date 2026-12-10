use super::{Result, fragment, unsupported};

pub(super) fn property(name: &str) -> bool {
    matches!(
        name,
        "fill"
            | "fill-opacity"
            | "fill-rule"
            | "stroke"
            | "stroke-width"
            | "stroke-linecap"
            | "stroke-linejoin"
            | "stroke-miterlimit"
            | "stroke-dasharray"
            | "stroke-dashoffset"
            | "stroke-opacity"
            | "opacity"
            | "color"
            | "paint-order"
            | "vector-effect"
            | "clip-path"
            | "clip-rule"
            | "mask"
            | "mask-type"
            | "filter"
            | "marker-start"
            | "marker-mid"
            | "marker-end"
            | "stop-color"
            | "stop-opacity"
            | "flood-color"
            | "flood-opacity"
            | "lighting-color"
            | "shape-rendering"
            | "text-rendering"
            | "image-rendering"
            | "color-interpolation"
            | "color-interpolation-filters"
            | "display"
            | "visibility"
            | "overflow"
            | "font-family"
            | "font-size"
            | "font-style"
            | "font-weight"
            | "font-variant"
            | "font-stretch"
            | "letter-spacing"
            | "word-spacing"
            | "direction"
            | "unicode-bidi"
            | "writing-mode"
            | "text-anchor"
            | "dominant-baseline"
            | "alignment-baseline"
            | "baseline-shift"
            | "text-decoration"
            | "white-space"
            | "transform-origin"
            | "transform-box"
            | "mix-blend-mode"
            | "isolation"
    )
}

pub(super) fn value<'a>(name: &str, input: &'a str) -> Result<Option<&'a str>> {
    let input = input.trim();
    if input.is_empty()
        || input.contains(['\\', '@', '{', '}', ';', ':', '<', '>'])
        || input.contains("/*")
    {
        return Err(unsupported());
    }
    if let Some((function, remainder)) = input.split_once('(')
        && function.eq_ignore_ascii_case("url")
    {
        if !matches!(
            name,
            "fill"
                | "stroke"
                | "clip-path"
                | "mask"
                | "filter"
                | "marker-start"
                | "marker-mid"
                | "marker-end"
        ) {
            return Err(unsupported());
        }
        let (target, fallback) = remainder.split_once(')').ok_or_else(unsupported)?;
        let target = target.trim();
        let target = target
            .strip_prefix('"')
            .and_then(|text| text.strip_suffix('"'))
            .or_else(|| {
                target
                    .strip_prefix('\'')
                    .and_then(|text| text.strip_suffix('\''))
            })
            .unwrap_or(target);
        let fallback = fallback.trim();
        if !fallback.is_empty() {
            if !matches!(name, "fill" | "stroke") {
                return Err(unsupported());
            }
            literal(fallback)?;
        }
        return Ok(Some(fragment(target)?));
    }
    literal(input)?;
    Ok(None)
}

fn literal(input: &str) -> Result<()> {
    for (prefix, _) in input.match_indices('(') {
        let function = input[..prefix]
            .rsplit(|ch: char| !ch.is_ascii_alphanumeric() && ch != '-')
            .next()
            .unwrap_or_default();
        if !matches!(
            function.to_ascii_lowercase().as_str(),
            "rgb"
                | "rgba"
                | "hsl"
                | "hsla"
                | "hwb"
                | "lab"
                | "lch"
                | "oklab"
                | "oklch"
                | "color"
                | "calc"
                | "min"
                | "max"
                | "clamp"
                | "blur"
                | "brightness"
                | "contrast"
                | "drop-shadow"
                | "grayscale"
                | "hue-rotate"
                | "invert"
                | "opacity"
                | "saturate"
                | "sepia"
        ) {
            return Err(unsupported());
        }
    }
    Ok(())
}

pub(super) fn declarations<'a>(
    input: &'a str,
    mut reference: impl FnMut(&'a str) -> Result<()>,
) -> Result<()> {
    for entry in input
        .split(';')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
    {
        let (property_name, literal) = entry.split_once(':').ok_or_else(unsupported)?;
        let property_name = property_name.trim();
        let literal = literal
            .trim()
            .strip_suffix("!important")
            .unwrap_or(literal.trim());
        if !property(property_name) {
            return Err(unsupported());
        }
        if let Some(id) = value(property_name, literal)? {
            reference(id)?;
        }
    }
    Ok(())
}

pub(super) fn stylesheet<'a>(
    mut input: &'a str,
    mut reference: impl FnMut(&'a str, &'a str) -> Result<()>,
) -> Result<()> {
    while !input.trim().is_empty() {
        let (selectors, body) = input.split_once('{').ok_or_else(unsupported)?;
        let (body, next) = body.split_once('}').ok_or_else(unsupported)?;
        if selectors.trim().is_empty()
            || !selectors.chars().all(|ch| {
                ch.is_alphanumeric() || ch.is_ascii_whitespace() || "#.-_,*>+~".contains(ch)
            })
        {
            return Err(unsupported());
        }
        declarations(body, |id| {
            for selector in selectors.split(',') {
                let subject = selector
                    .trim()
                    .rsplit(|ch: char| ch.is_ascii_whitespace() || ">+~".contains(ch))
                    .next()
                    .filter(|part| !part.is_empty())
                    .ok_or_else(unsupported)?;
                reference(subject, id)?;
            }
            Ok(())
        })?;
        input = next;
    }
    Ok(())
}

// An ancestor or sibling selector can only narrow the candidate list for
// a reference. Checking the rightmost compound also covers those cases.
pub(super) fn may_apply(mut subject: &str, tag: &str, id: Option<&str>, classes: &str) -> bool {
    let tag_end = subject.find(['.', '#']).unwrap_or(subject.len());
    if !matches!(&subject[..tag_end], "" | "*") && &subject[..tag_end] != tag {
        return false;
    }
    subject = &subject[tag_end..];
    while let Some(prefix) = subject.as_bytes().first() {
        let rest = &subject[1..];
        let end = rest.find(['.', '#']).unwrap_or(rest.len());
        let name = &rest[..end];
        if name.is_empty()
            || match prefix {
                b'#' => id != Some(name),
                b'.' => !classes.split_ascii_whitespace().any(|class| class == name),
                _ => true,
            }
        {
            return false;
        }
        subject = &rest[end..];
    }
    true
}
