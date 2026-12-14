use std::{
    fs::File,
    io::{self, Cursor, Read},
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use quick_xml::{NsReader, events::Event, name::ResolveResult};

use super::{MetadataFile, details, is_image};
use crate::{
    AssetFormat, AssetRef, Error, Project, Result,
    assets::{AssetPreview, AssetStore, MAX_FILE_BYTES, MAX_SPACE_IMPORT_BYTES, preview_image},
    local_tool::{Scratch, executable, run_raw},
    project::sources::SourceFile,
};
use serde::Serialize;

const MAX_PDF_BYTES: u64 = 24 * 1024 * 1024;
const MAX_PREVIEW_BYTES: u64 = 8 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 1_200;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MetadataPreview {
    Image { png: Vec<u8> },
    Svg { base64: String },
    Pdf { base64: String },
    Font { base64: String },
    Text { text: String },
    Table { rows: Vec<Vec<String>> },
}

pub(super) fn comparison_pdf(bytes: &[u8]) -> Result<MetadataPreview> {
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(Error::Link(
            "METADATA_COMPARISON_LIMIT",
            "PDF comparison supports files up to 24 MiB per version",
        ));
    }
    Ok(MetadataPreview::Pdf {
        base64: STANDARD.encode(bytes),
    })
}

pub(super) fn comparison_image(bytes: Vec<u8>, format: AssetFormat) -> Result<MetadataPreview> {
    visual(crate::assets::visual_thumbnail_bytes(bytes, format, 1440)?)
        .ok_or(Error::AssetUnavailable)
}

pub(super) fn render(project: &Project, file: MetadataFile) -> Result<Option<MetadataPreview>> {
    let MetadataFile {
        asset, inspection, ..
    } = file;
    if verified(project, &asset) {
        return render_source(project, asset);
    }
    let mime = inspection
        .as_ref()
        .map(|data| data.mime.as_str())
        .unwrap_or_default();
    let archive = inspection
        .as_ref()
        .and_then(|data| {
            data.fields
                .iter()
                .find(|field| field.group == "Archive" && field.label == "First entries")
        })
        .map(|field| field.value.as_str());
    render_contents(project, asset, mime, archive)
}

pub(super) fn render_asset(project: &Project, asset: AssetRef) -> Result<Option<MetadataPreview>> {
    render_source(project, SourceFile::Managed(asset))
}

pub(super) fn render_source(
    project: &Project,
    source: SourceFile,
) -> Result<Option<MetadataPreview>> {
    let Some(format) = source.format() else {
        return Ok(None);
    };
    if (is_image(format) || format.is_vector())
        && let SourceFile::Managed(asset) = &source
        && !project.editor_outputs.contains_key(&asset.asset_id)
        && !project.is_privacy_asset(asset)
    {
        return Ok(visual(
            AssetStore::open(&project.root, &project.connection, false)?
                .visual_thumbnail(asset, 384)?,
        ));
    }
    let mime = match format {
        AssetFormat::Pdf => "application/pdf",
        AssetFormat::Docx => {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        }
        AssetFormat::Odt => "application/vnd.oasis.opendocument.text",
        AssetFormat::Pptx => {
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        }
        AssetFormat::Xlsx => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        AssetFormat::Csv => "text/csv",
        AssetFormat::Tsv => "text/tab-separated-values",
        AssetFormat::Txt | AssetFormat::Md => "text/plain",
        AssetFormat::Json => "application/json",
        AssetFormat::Mp4 => "video/mp4",
        AssetFormat::Mov => "video/quicktime",
        AssetFormat::Mkv => "video/x-matroska",
        AssetFormat::Webm => "video/webm",
        AssetFormat::Wav => "audio/wav",
        AssetFormat::Flac => "audio/flac",
        AssetFormat::Mp3 => "audio/mpeg",
        AssetFormat::Aac => "audio/aac",
        AssetFormat::M4a => "audio/mp4",
        AssetFormat::Svg | AssetFormat::Svgz => "image/svg+xml",
        AssetFormat::Eps => "application/postscript",
        AssetFormat::Ttf => "font/ttf",
        AssetFormat::Otf => "font/otf",
        AssetFormat::Ttc => "font/collection",
        AssetFormat::Woff => "font/woff",
        AssetFormat::Woff2 => "font/woff2",
        AssetFormat::Zip => "application/zip",
        _ => "",
    };
    render_contents(project, source, mime, None)
}

fn verified(project: &Project, source: &SourceFile) -> bool {
    matches!(source, SourceFile::Managed(asset) if project.is_verified_privacy_version(asset.version_id))
}

fn visual(preview: AssetPreview) -> Option<MetadataPreview> {
    match preview {
        AssetPreview::Image { png } => Some(MetadataPreview::Image { png }),
        AssetPreview::Svg { base64 } => Some(MetadataPreview::Svg { base64 }),
        AssetPreview::Pdf { base64 } => Some(MetadataPreview::Pdf { base64 }),
        _ => None,
    }
}

fn render_vector(
    project: &Project,
    asset: &mut SourceFile,
    format: AssetFormat,
) -> Result<Option<MetadataPreview>> {
    let limit = crate::assets::vector::preview_limit(format);
    if asset.bytes() > limit {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    read(project, asset, &mut bytes, limit)?;
    Ok(visual(crate::assets::vector::preview(format, bytes, 448)?))
}

fn render_contents(
    project: &Project,
    mut asset: SourceFile,
    mime: &str,
    archive: Option<&str>,
) -> Result<Option<MetadataPreview>> {
    let vector_format = match (mime, asset.format()) {
        ("application/postscript", _) => Some(AssetFormat::Eps),
        ("image/svg+xml", Some(AssetFormat::Svgz)) => Some(AssetFormat::Svgz),
        _ => None,
    };
    if let Some(format) = vector_format {
        return render_vector(project, &mut asset, format);
    }
    let raster = asset
        .format()
        .filter(|format| is_image(*format))
        .or(match mime {
            "image/jpeg" => Some(AssetFormat::Jpeg),
            "image/png" => Some(AssetFormat::Png),
            "image/tiff" => Some(AssetFormat::Tiff),
            "image/gif" => Some(AssetFormat::Gif),
            "image/webp" => Some(AssetFormat::Webp),
            "image/heic" | "image/heif" => Some(AssetFormat::Heic),
            "image/avif" => Some(AssetFormat::Avif),
            "image/vnd.adobe.photoshop" => Some(AssetFormat::Psd),
            "image/x-exr" => Some(AssetFormat::Exr),
            "image/x-canon-cr2" | "image/x-canon-cr3" | "image/x-fuji-raf" => {
                Some(AssetFormat::Raw)
            }
            _ => None,
        });
    if let Some(format) = raster {
        if asset.bytes() > MAX_FILE_BYTES {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        read(project, &mut asset, &mut bytes, MAX_FILE_BYTES)?;
        return Ok(image(bytes, format));
    }
    if let Some(demuxer) = media_demuxer(mime) {
        return media(project, &mut asset, demuxer, mime, false);
    }
    if matches!(
        mime,
        "application/zip" | "application/x-7z-compressed" | "application/vnd.rar"
    ) && let Some(archive) = archive
    {
        return Ok(excerpt(archive));
    }
    let limit = match mime {
        "application/pdf" => MAX_PDF_BYTES,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        | "application/vnd.oasis.opendocument.text"
        | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        | "application/zip"
        | "text/plain"
        | "text/csv"
        | "text/tab-separated-values"
        | "application/json"
        | "font/ttf"
        | "font/otf"
        | "font/woff"
        | "font/woff2"
        | "font/collection"
        | "image/svg+xml" => MAX_PREVIEW_BYTES,
        _ => return Ok(None),
    };
    if asset.bytes() > limit {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    read(project, &mut asset, &mut bytes, limit)?;
    let thumbnail = match mime {
        "application/pdf" => Some(MetadataPreview::Pdf {
            base64: STANDARD.encode(bytes),
        }),
        "image/svg+xml" => Some(MetadataPreview::Svg {
            base64: STANDARD.encode(bytes),
        }),
        "font/ttf" | "font/otf" | "font/woff" | "font/woff2" | "font/collection" => {
            Some(MetadataPreview::Font {
                base64: STANDARD.encode(bytes),
            })
        }
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
            // An edited document can still contain the thumbnail saved by the original author.
            if matches!(&asset, SourceFile::Managed(asset) if project.editor_outputs.contains_key(&asset.asset_id))
            {
                super::super::document_text::docx_text(&bytes, &mut || Ok(()))
                    .ok()
                    .and_then(|text| excerpt(&text))
            } else {
                document(bytes, AssetFormat::Docx)
            }
        }
        "application/vnd.oasis.opendocument.text" => document(bytes, AssetFormat::Odt),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => {
            document(bytes, AssetFormat::Pptx)
        }
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => {
            crate::dataset::file_excerpt(&bytes, None).map(|rows| MetadataPreview::Table { rows })
        }
        "text/csv" | "text/tab-separated-values" => {
            details::text_data(&bytes, true).and_then(|(text, _)| {
                let delimiter = if mime == "text/csv" {
                    details::infer_delimiter(&text)
                } else {
                    '\t'
                };
                crate::dataset::file_excerpt(&bytes, Some((&text, delimiter)))
                    .map(|rows| MetadataPreview::Table { rows })
                    .or_else(|| excerpt(&text))
            })
        }
        "application/zip" => zip_excerpt(&bytes),
        _ => details::text_data(&bytes, mime == "text/plain").and_then(|(text, _)| excerpt(&text)),
    };
    Ok(thumbnail)
}

pub(super) fn embedded(project: &Project, file: MetadataFile) -> Result<Option<MetadataPreview>> {
    let MetadataFile {
        mut asset,
        inspection,
        ..
    } = file;
    if verified(project, &asset) {
        return Ok(None);
    }
    if let Some(data) = &inspection
        && data.embedded_image.as_deref() == Some("Audio cover")
        && let Some(demuxer) = media_demuxer(&data.mime)
    {
        return media(project, &mut asset, demuxer, &data.mime, true);
    }
    if !asset.format().is_some_and(is_image) || asset.bytes() > MAX_FILE_BYTES {
        return Ok(None);
    }
    let Some(program) = executable("FORGE_METADATA_EXIFTOOL", "exiftool") else {
        return Ok(None);
    };
    let scratch = Scratch::new(asset.name(), &[])?;
    read(
        project,
        &mut asset,
        &mut File::create(&scratch.file)?,
        MAX_FILE_BYTES,
    )?;
    let name = scratch
        .file
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::AssetUnavailable)?;
    let preferred = inspection
        .as_ref()
        .and_then(|data| data.embedded_image.as_deref());
    let tags = super::tools::EMBEDDED_IMAGE_TAGS;
    for tag in preferred
        .into_iter()
        .filter(|tag| tags.contains(tag))
        .chain(tags.into_iter().filter(|tag| Some(*tag) != preferred))
    {
        let option = format!("-{tag}");
        let args = ["-config", "", "-b", &option, "--", name];
        if let Ok(Some(bytes)) = run_raw(
            &program,
            &scratch.directory,
            &args,
            std::process::Stdio::null(),
            (Duration::from_secs(6), MAX_PREVIEW_BYTES),
            &mut || Ok(()),
        ) {
            let format = if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
                Some(AssetFormat::Jpeg)
            } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                Some(AssetFormat::Png)
            } else {
                None
            };
            if let Some(format) = format
                && let Some(preview) = image(bytes, format)
            {
                return Ok(Some(preview));
            }
        }
    }
    Ok(None)
}

fn read(
    project: &Project,
    asset: &mut SourceFile,
    output: &mut impl std::io::Write,
    limit: u64,
) -> Result<()> {
    let expected = match asset {
        SourceFile::Directory(file) => file.sha256.clone(),
        SourceFile::Managed(_) => None,
    };
    asset.verify(project, output, limit, || Ok(()))?;
    if let Some(expected) = expected
        && let SourceFile::Directory(file) = asset
        && file.sha256.as_deref() != Some(&expected)
    {
        return Err(Error::AssetIntegrity);
    }
    Ok(())
}

fn image(bytes: Vec<u8>, format: AssetFormat) -> Option<MetadataPreview> {
    match preview_image(bytes, format).ok()? {
        AssetPreview::Image { png } => Some(MetadataPreview::Image { png }),
        _ => None,
    }
}

fn excerpt(text: &str) -> Option<MetadataPreview> {
    let text: String = text
        .trim()
        .chars()
        .filter(|ch| !ch.is_control() || matches!(ch, '\n' | '\t'))
        .take(MAX_TEXT_CHARS)
        .collect();
    (!text.is_empty()).then_some(MetadataPreview::Text { text })
}

fn document(bytes: Vec<u8>, format: AssetFormat) -> Option<MetadataPreview> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes.as_slice())).ok()?;
    if archive.len() > 4096 {
        return None;
    }
    let thumbnails: &[(&str, AssetFormat)] = if format == AssetFormat::Odt {
        &[("Thumbnails/thumbnail.png", AssetFormat::Png)]
    } else {
        &[
            ("docProps/thumbnail.jpeg", AssetFormat::Jpeg),
            ("docProps/thumbnail.png", AssetFormat::Png),
        ]
    };
    for &(name, format) in thumbnails {
        if let Some(data) = member(&mut archive, name)
            && let Some(preview) = image(data, format)
        {
            return Some(preview);
        }
    }
    let text = match format {
        AssetFormat::Docx => super::super::document_text::docx_text(&bytes, &mut || Ok(())).ok()?,
        AssetFormat::Odt => odt_text(&member(&mut archive, "content.xml")?)?,
        AssetFormat::Pptx => AssetStore::office_pages(bytes, format)
            .ok()?
            .into_iter()
            .next()?,
        _ => return None,
    };
    excerpt(&text)
}

fn zip_excerpt(bytes: &[u8]) -> Option<MetadataPreview> {
    let archive = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let names = archive
        .file_names()
        .filter_map(std::result::Result::ok)
        .take(12)
        .collect::<Vec<_>>()
        .join("\n");
    excerpt(&names)
}

fn member(archive: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<Vec<u8>> {
    let item = archive.by_name(name).ok()?;
    let size = item.size();
    if !item.is_file() || item.is_symlink() || size > MAX_PREVIEW_BYTES {
        return None;
    }
    let mut data = Vec::new();
    item.take(size + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 == size).then_some(data)
}

fn odt_text(xml: &[u8]) -> Option<String> {
    let mut reader = NsReader::from_reader(xml);
    let mut depth = 0usize;
    let mut paragraph = None;
    let mut output = String::new();
    while output.len() < MAX_TEXT_CHARS {
        let (ns, event) = reader.read_resolved_event().ok()?;
        match event {
            Event::Start(element) => {
                depth += 1;
                if depth > 256 {
                    return None;
                }
                if paragraph.is_none()
                    && matches!(ns, ResolveResult::Bound(value) if value.as_ref() == "urn:oasis:names:tc:opendocument:xmlns:text:1.0")
                    && matches!(element.local_name().as_ref(), "p" | "h")
                {
                    paragraph = Some(depth);
                }
            }
            Event::End(_) => {
                if paragraph == Some(depth) {
                    output.push('\n');
                    paragraph = None;
                }
                depth = depth.checked_sub(1)?;
            }
            Event::Text(text) if paragraph.is_some() => {
                output.extend(text.xml10_content().chars().take(MAX_TEXT_CHARS));
            }
            Event::GeneralRef(reference) if paragraph.is_some() => {
                if let Some(ch) = reference.resolve_char_ref().ok()? {
                    output.push(ch);
                } else if let Some(value) =
                    quick_xml::escape::resolve_xml_entity(reference.as_ref())
                {
                    output.push_str(value);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Some(output)
}

fn media_demuxer(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "video/mp4" | "video/quicktime" | "audio/mp4" | "image/avif" => "mov",
        "video/webm" | "video/x-matroska" => "matroska",
        "video/x-msvideo" => "avi",
        "audio/wav" => "wav",
        "audio/flac" => "flac",
        "audio/mpeg" => "mp3",
        "audio/aac" => "aac",
        "audio/ogg" => "ogg",
        "audio/aiff" => "aiff",
        _ => return None,
    })
}

fn media(
    project: &Project,
    asset: &mut SourceFile,
    demuxer: &str,
    mime: &str,
    cover_only: bool,
) -> Result<Option<MetadataPreview>> {
    let video = mime.starts_with("video/");
    if video && asset.bytes() > MAX_SPACE_IMPORT_BYTES {
        return Ok(None);
    }
    let Some(program) = executable("FORGE_MEDIA_FFMPEG", "ffmpeg") else {
        return Ok(None);
    };
    let audio = mime.starts_with("audio/");
    let scratch = Scratch::new(asset.name(), &[])?;
    let verified = verified(project, asset);
    let open = |asset: &SourceFile| match asset {
        _ if verified => Ok(File::open(&scratch.file)?),
        SourceFile::Managed(file) if video => {
            AssetStore::open(&project.root, &project.connection, false)?
                .open_verified_blob(file, || Ok(()))
        }
        SourceFile::Directory(file) if video || file.sha256.is_none() => {
            crate::directory::inspection_file(&project.root, file)
        }
        _ => Ok(File::open(&scratch.file)?),
    };
    if verified {
        let limit = if video {
            MAX_SPACE_IMPORT_BYTES
        } else {
            MAX_FILE_BYTES
        };
        read(project, asset, &mut File::create(&scratch.file)?, limit)?;
    } else if video && matches!(asset, SourceFile::Directory(file) if file.sha256.is_some()) {
        read(project, asset, &mut io::sink(), MAX_FILE_BYTES)?;
    } else if !video && !matches!(asset, SourceFile::Directory(file) if file.sha256.is_none()) {
        read(
            project,
            asset,
            &mut File::create(&scratch.file)?,
            MAX_FILE_BYTES,
        )?;
    }
    let decode = |output: &[&str]| {
        let mut args = vec![
            "-hide_banner",
            "-v",
            "error",
            "-nostdin",
            "-max_alloc",
            "134217728",
            "-filter_threads",
            "1",
            "-filter_complex_threads",
            "1",
            "-protocol_whitelist",
            "fd,pipe",
            "-f",
            demuxer,
            "-threads",
            "2",
            "-max_pixels",
            "40000000",
            "-i",
            "fd:",
        ];
        args.extend_from_slice(output);
        args.extend_from_slice(&[
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgba",
            "-threads",
            "1",
            "-c:v",
            "png",
            "-f",
            "image2pipe",
            "pipe:1",
        ]);
        run_raw(
            &program,
            &scratch.directory,
            &args,
            open(asset)?.into(),
            (Duration::from_secs(6), 2 * 1024 * 1024),
            &mut || Ok(()),
        )
    };
    let scale =
        "scale=w='min(iw,384)':h='min(ih,384)':force_original_aspect_ratio=decrease,setsar=1";
    let stream = if cover_only {
        "0:v:disp:attached_pic"
    } else if audio {
        "0:v:0"
    } else {
        "0:V:0"
    };
    let png = decode(&["-map", stream, "-an", "-sn", "-dn", "-vf", scale])?;
    let png = match png {
        None if audio && !cover_only => decode(&[
            "-filter_complex",
            "[0:a:0]atrim=duration=15,aformat=channel_layouts=mono,aresample=8000,showwavespic=s=384x180:colors=0x484848[wave]",
            "-map",
            "[wave]",
            "-an",
        ])?,
        png => png,
    };
    Ok(png
        .filter(|png| png.starts_with(b"\x89PNG\r\n\x1a\n"))
        .map(|png| MetadataPreview::Image { png }))
}
