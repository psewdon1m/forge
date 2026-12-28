use std::path::Path;

use crate::{AssetFormat, Content};

#[derive(Clone, Copy)]
pub(crate) enum Filter {
    Type,
    Extension,
}

const GROUPS: [(&str, &str); 11] = [
    ("images", "Images, photography & digital graphics"),
    ("raw", "Camera RAW"),
    ("video", "Video"),
    ("audio", "Audio"),
    ("documents", "PDF & documents"),
    ("vector", "Vector graphics"),
    ("tables", "Tables & structured data"),
    ("archives", "Archives & containers"),
    ("windows", "Windows executables"),
    ("fonts", "Fonts"),
    ("models", "3D, animation & CAD"),
];

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub(crate) struct Group(usize);

impl Group {
    pub(crate) fn of(format: AssetFormat) -> Option<Self> {
        use AssetFormat::*;
        Some(Self(match format {
            Png | Jpeg | Webp | Gif | Exr | Tiff | Heic | Avif | Psd | Psb => 0,
            Raw => 1,
            Webm | Mp4 | Mov | Mkv => 2,
            Wav | Mp3 | Flac | Aac | M4a => 3,
            Txt | Md | Py | Html | Pdf | Docx | Odt | Pptx => 4,
            Svg | Svgz | Ai | Eps => 5,
            Csv | Tsv | Xlsx | Json => 6,
            Zip | SevenZip | Rar => 7,
            Exe | Dll => 8,
            Ttf | Otf | Ttc | Woff | Woff2 => 9,
            Obj | Fbx | Gltf | Glb | Usd | Abc | Step => 10,
            Opaque => return None,
        }))
    }

    pub(crate) fn from_id(id: &str) -> Option<Self> {
        GROUPS.iter().position(|(key, _)| *key == id).map(Self)
    }

    pub(crate) fn ports() -> impl Iterator<Item = (&'static str, &'static str)> {
        GROUPS.into_iter()
    }

    pub(crate) fn id(self) -> &'static str {
        GROUPS[self.0].0
    }
}

pub(crate) fn extension(name: &str) -> Option<&str> {
    Path::new(name).extension()?.to_str()
}

pub(crate) fn extension_format(extension: &str) -> Option<AssetFormat> {
    if extension.is_empty()
        || extension.len() > 12
        || !extension.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return None;
    }
    AssetFormat::from_path(Path::new(&format!("file.{extension}"))).ok()
}

impl Filter {
    pub(crate) fn from_type(type_id: &str) -> Option<Self> {
        match type_id {
            "forge.file-type-filter" => Some(Self::Type),
            "forge.file-extension-filter" => Some(Self::Extension),
            _ => None,
        }
    }

    pub(crate) fn from_content(content: &Content) -> Option<Self> {
        match content {
            Content::Portal {
                type_id,
                schema_version: 1,
                ..
            } => Self::from_type(type_id),
            _ => None,
        }
    }

    pub(crate) fn provides(self, port: &str) -> bool {
        match self {
            Self::Type => Group::from_id(port).is_some(),
            Self::Extension => {
                !port.bytes().any(|b| b.is_ascii_uppercase()) && extension_format(port).is_some()
            }
        }
    }
}
