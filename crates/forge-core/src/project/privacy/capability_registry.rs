use crate::AssetFormat;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::project) enum CleanerAdapter {
    Jpeg,
    Png,
    Webp,
    Gif,
    ExifToolImage,
    PhotoshopComposite,
    Wave,
    Flac,
    PdfRender,
    ZipPackage,
    Svg,
    Scene,
    Markdown,
    Unchanged,
    MediaRemux,
}

impl CleanerAdapter {
    pub(in crate::project) fn for_format(format: AssetFormat) -> Option<Self> {
        use AssetFormat::*;

        Some(match format {
            Jpeg => Self::Jpeg,
            Png => Self::Png,
            Webp => Self::Webp,
            Gif => Self::Gif,
            Tiff | Raw | Heic => Self::ExifToolImage,
            Psd => Self::PhotoshopComposite,
            Wav => Self::Wave,
            Flac => Self::Flac,
            Pdf => Self::PdfRender,
            Zip | Docx | Xlsx | Pptx | Odt => Self::ZipPackage,
            Svg | Svgz => Self::Svg,
            Obj | Fbx | Gltf | Glb | Usd | Abc | Step => Self::Scene,
            Md => Self::Markdown,
            Txt | Csv | Tsv | Json => Self::Unchanged,
            Mp3 | Aac | M4a | Mp4 | Mov | Mkv | Webm => Self::MediaRemux,
            Psb | Exr | Avif | Ai | Eps | SevenZip | Rar | Exe | Dll | Ttf | Otf | Ttc | Woff
            | Woff2 | Html | Py | Opaque => {
                return None;
            }
        })
    }

    pub(in crate::project) fn description(self) -> &'static str {
        match self {
            Self::ExifToolImage => "ExifTool rewrite for supported variants",
            Self::PhotoshopComposite => "Photoshop merged image rewrite",
            Self::PdfRender => "Visible page rendering and PDF rewrite",
            Self::MediaRemux => "FFmpeg stream selection and remux",
            Self::Unchanged => "Content copied without metadata removal",
            _ => "Format-specific rewrite",
        }
    }
}

pub(in crate::project) fn verified_photo_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Jpeg
            | AssetFormat::Exr
            | AssetFormat::Avif
            | AssetFormat::Raw
            | AssetFormat::Psd
            | AssetFormat::Psb
            | AssetFormat::Heic
    ) || verified_raster_sequence_profile(format)
}

pub(in crate::project) fn verified_raster_sequence_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Tiff | AssetFormat::Gif | AssetFormat::Webp
    )
}

pub(in crate::project) fn verified_animation_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Png | AssetFormat::Gif | AssetFormat::Webp
    )
}

pub(in crate::project) fn verified_static_scene_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Obj
            | AssetFormat::Fbx
            | AssetFormat::Gltf
            | AssetFormat::Glb
            | AssetFormat::Usd
    )
}

pub(in crate::project) fn verified_document_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Txt
            | AssetFormat::Md
            | AssetFormat::Csv
            | AssetFormat::Tsv
            | AssetFormat::Json
            | AssetFormat::Docx
            | AssetFormat::Xlsx
            | AssetFormat::Pptx
            | AssetFormat::Odt
    )
}

pub(in crate::project) fn verified_av_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Wav
            | AssetFormat::Flac
            | AssetFormat::Mp3
            | AssetFormat::Aac
            | AssetFormat::M4a
            | AssetFormat::Mp4
            | AssetFormat::Mov
            | AssetFormat::Mkv
            | AssetFormat::Webm
    )
}

pub(in crate::project) fn archive_member_profile(format: AssetFormat) -> bool {
    matches!(
        format,
        AssetFormat::Zip
            | AssetFormat::Png
            | AssetFormat::Pdf
            | AssetFormat::Svg
            | AssetFormat::Svgz
    ) || verified_photo_profile(format)
        || verified_static_scene_profile(format)
        || verified_document_profile(format)
        || verified_av_profile(format)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_a_format_does_not_register_a_cleaning_adapter() {
        assert!(verified_photo_profile(AssetFormat::Exr));
        assert_eq!(CleanerAdapter::for_format(AssetFormat::Exr), None);
        assert_eq!(CleanerAdapter::for_format(AssetFormat::Rar), None);
        assert_eq!(CleanerAdapter::for_format(AssetFormat::Opaque), None);
        assert_eq!(
            CleanerAdapter::for_format(AssetFormat::Json),
            Some(CleanerAdapter::Unchanged)
        );
    }

    #[test]
    fn media_and_pdf_use_distinct_preparation_paths() {
        assert_eq!(
            CleanerAdapter::for_format(AssetFormat::Pdf),
            Some(CleanerAdapter::PdfRender)
        );
        assert_eq!(
            CleanerAdapter::for_format(AssetFormat::Mp4),
            Some(CleanerAdapter::MediaRemux)
        );
    }

    #[test]
    fn scene_rewriting_does_not_imply_verified_scene_support() {
        assert!(verified_static_scene_profile(AssetFormat::Glb));
        assert!(verified_static_scene_profile(AssetFormat::Gltf));
        assert!(verified_static_scene_profile(AssetFormat::Obj));
        assert_eq!(
            CleanerAdapter::for_format(AssetFormat::Fbx),
            Some(CleanerAdapter::Scene)
        );
        assert!(verified_static_scene_profile(AssetFormat::Fbx));
        assert!(verified_static_scene_profile(AssetFormat::Usd));
        assert_eq!(
            CleanerAdapter::for_format(AssetFormat::Abc),
            Some(CleanerAdapter::Scene)
        );
        assert!(!verified_static_scene_profile(AssetFormat::Abc));
    }
}
