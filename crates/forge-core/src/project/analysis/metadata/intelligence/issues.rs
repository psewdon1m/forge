use serde::{Deserialize, Serialize};

use super::Status;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::project::analysis::metadata) enum StructureIssue {
    MemberByteLimit,
    TotalExpandedByteLimit,
    NestedDepthLimit,
    DecodedOutputLimit,
    ArtifactCountLimit,
    InspectionTimeout,
    ArchiveDirectoryInvalid,
    ArchiveMemberUnreadable,
    ArchiveMemberSizeMismatch,
    ArchiveReaderMissing,
    UnsafeMemberPath,
    UnsupportedMember,
    TiffHeaderInvalid,
    TiffIfdCycle,
    TiffIfdOffsetInvalid,
    TiffIfdTableTruncated,
    TiffIfdEmpty,
    TiffIfdEntryLimit,
    TiffIfdCountLimit,
    TiffIfdReferenceInvalid,
    StructureBlockLimit,
    PhotoshopHeaderInvalid,
    PhotoshopSectionInvalid,
    PhotoshopLayerInvalid,
    PhotoshopLinkedObjectInvalid,
    PhotoshopDescriptorUnsupported,
    PhotoshopLinkUnresolved,
    ExternalResourceReferenceDetected,
    HeifItemTableInvalid,
    HeifItemProfileUnsupported,
    HeifItemPropertiesInvalid,
    HeifItemReferencesInvalid,
    HeifDerivationCycle,
    HeifItemLocationInvalid,
    HeifItemConstructionUnsupported,
    HeifItemProtected,
    HeifExternalResource,
    HeifInventoryLimit,
    ExrHeaderInvalid,
    ExrProfileUnsupported,
    ExrChannelListInvalid,
    ExrPreviewInvalid,
    ExrPreviewEncodingFailed,
    ExrChunkCountInvalid,
    ExrChunkTableInvalid,
    ExrChunkPartInvalid,
    ExrChunkCoordinatesInvalid,
    ExrChunkRangeInvalid,
    ExrChunkOverlap,
    ExrInventoryLimit,
    WebpContainerInvalid,
    WebpImageInvalid,
    WebpAnimationInvalid,
    WebpFrameInvalid,
    WebpMetadataInvalid,
    WebpTrailingData,
    ApngControlInvalid,
    ApngSequenceInvalid,
    ApngGeometryInvalid,
    ApngFrameCountInvalid,
    ApngFrameDataInvalid,
    ApngFrameDecodeInvalid,
    PdfInputLimit,
    PdfParserLimit,
    PdfParseFailed,
    PdfWorkerFailed,
    PdfReaderOutputLimit,
    PdfObjectIndexLimit,
    PdfPageIndexLimit,
    PdfPageAncestorLimit,
    PdfPageTreeCycle,
    PdfPageParentUnreadable,
    PdfPageAnnotationLimit,
    PdfAttachmentCountLimit,
    PdfAttachmentSearchLimit,
    PdfAttachmentByteLimit,
    PdfAttachmentFilterLimit,
    PdfAttachmentUnreadable,
}

impl StructureIssue {
    pub(super) fn status(self) -> Status {
        match self {
            Self::MemberByteLimit
            | Self::TotalExpandedByteLimit
            | Self::NestedDepthLimit
            | Self::DecodedOutputLimit
            | Self::ArtifactCountLimit
            | Self::InspectionTimeout
            | Self::TiffIfdEntryLimit
            | Self::TiffIfdCountLimit
            | Self::StructureBlockLimit
            | Self::HeifInventoryLimit
            | Self::ExrInventoryLimit
            | Self::PdfInputLimit
            | Self::PdfParserLimit
            | Self::PdfReaderOutputLimit
            | Self::PdfObjectIndexLimit
            | Self::PdfPageIndexLimit
            | Self::PdfPageAncestorLimit
            | Self::PdfPageAnnotationLimit
            | Self::PdfAttachmentCountLimit
            | Self::PdfAttachmentSearchLimit
            | Self::PdfAttachmentByteLimit
            | Self::PdfAttachmentFilterLimit => Status::Limit,
            Self::ArchiveDirectoryInvalid
            | Self::ArchiveMemberUnreadable
            | Self::ArchiveMemberSizeMismatch
            | Self::TiffHeaderInvalid
            | Self::TiffIfdCycle
            | Self::TiffIfdOffsetInvalid
            | Self::TiffIfdTableTruncated
            | Self::TiffIfdEmpty
            | Self::TiffIfdReferenceInvalid
            | Self::PhotoshopHeaderInvalid
            | Self::PhotoshopSectionInvalid
            | Self::PhotoshopLayerInvalid
            | Self::PhotoshopLinkedObjectInvalid
            | Self::HeifItemTableInvalid
            | Self::HeifItemPropertiesInvalid
            | Self::HeifItemReferencesInvalid
            | Self::HeifDerivationCycle
            | Self::HeifItemLocationInvalid
            | Self::ExrHeaderInvalid
            | Self::ExrChannelListInvalid
            | Self::ExrPreviewInvalid
            | Self::ExrChunkCountInvalid
            | Self::ExrChunkTableInvalid
            | Self::ExrChunkPartInvalid
            | Self::ExrChunkCoordinatesInvalid
            | Self::ExrChunkRangeInvalid
            | Self::ExrChunkOverlap
            | Self::WebpContainerInvalid
            | Self::WebpImageInvalid
            | Self::WebpAnimationInvalid
            | Self::WebpFrameInvalid
            | Self::ApngControlInvalid
            | Self::ApngSequenceInvalid
            | Self::ApngGeometryInvalid
            | Self::ApngFrameCountInvalid
            | Self::ApngFrameDataInvalid
            | Self::ApngFrameDecodeInvalid
            | Self::PdfParseFailed
            | Self::PdfPageTreeCycle
            | Self::PdfPageParentUnreadable
            | Self::PdfAttachmentUnreadable => Status::Malformed,
            Self::UnsafeMemberPath | Self::UnsupportedMember | Self::ExrProfileUnsupported => {
                Status::Unsupported
            }
            Self::ArchiveReaderMissing | Self::PdfWorkerFailed | Self::ExrPreviewEncodingFailed => {
                Status::Unavailable
            }
            Self::PhotoshopDescriptorUnsupported
            | Self::PhotoshopLinkUnresolved
            | Self::HeifItemProfileUnsupported
            | Self::HeifItemConstructionUnsupported
            | Self::HeifItemProtected
            | Self::HeifExternalResource
            | Self::WebpMetadataInvalid
            | Self::WebpTrailingData
            | Self::ExternalResourceReferenceDetected => Status::Partial,
        }
    }

    pub(in crate::project::analysis::metadata) fn detail(self) -> &'static str {
        match self {
            Self::MemberByteLimit => "This member exceeds the per-member expanded-byte limit.",
            Self::TotalExpandedByteLimit => {
                "This member exceeds the remaining expanded-byte budget for the source."
            }
            Self::NestedDepthLimit => {
                "The nested representation is beyond the supported extraction depth."
            }
            Self::DecodedOutputLimit => {
                "The reader produced more bytes than the allowed output for this member."
            }
            Self::ArtifactCountLimit => "The source has more members than the inventory can list.",
            Self::InspectionTimeout => "The inspection reached its time limit.",
            Self::ArchiveDirectoryInvalid => "The ZIP central directory could not be read.",
            Self::ArchiveMemberUnreadable => {
                "The member could not be read or failed its integrity check."
            }
            Self::ArchiveMemberSizeMismatch => {
                "The member's available content and declared size disagree."
            }
            Self::ArchiveReaderMissing => "The required archive reader is missing.",
            Self::UnsafeMemberPath => "The member has an unsafe path or is a filesystem link.",
            Self::UnsupportedMember => "The member representation is not supported by this reader.",
            Self::TiffHeaderInvalid => {
                "The TIFF header is incomplete or has invalid offset fields."
            }
            Self::TiffIfdCycle => "An IFD pointer loops back to an active TIFF directory.",
            Self::TiffIfdOffsetInvalid => "An IFD starts outside the TIFF directory area.",
            Self::TiffIfdTableTruncated => {
                "The IFD entries or next-directory pointer extend past the available bytes."
            }
            Self::TiffIfdEmpty => "The IFD declares no entries.",
            Self::TiffIfdEntryLimit => "The IFD exceeds the maximum entries per directory.",
            Self::TiffIfdCountLimit => "The TIFF exceeds the maximum number of directories.",
            Self::TiffIfdReferenceInvalid => {
                "An IFD pointer array has an invalid type, count or byte range."
            }
            Self::StructureBlockLimit => "The structure map has reached its block limit.",
            Self::PhotoshopHeaderInvalid => "The Photoshop file header is invalid or incomplete.",
            Self::PhotoshopSectionInvalid => {
                "A Photoshop section or image resource has an invalid size or signature."
            }
            Self::PhotoshopLayerInvalid => {
                "A Photoshop layer record, group boundary, or channel extent is invalid."
            }
            Self::PhotoshopLinkedObjectInvalid => {
                "A Photoshop linked-object record has an invalid type or boundary."
            }
            Self::PhotoshopDescriptorUnsupported => {
                "A Photoshop object descriptor could not be mapped within the supported representation."
            }
            Self::PhotoshopLinkUnresolved => {
                "A Photoshop smart-object layer has no unique matching object record."
            }
            Self::ExternalResourceReferenceDetected => {
                "An external Photoshop resource is referenced. Its contents were not accessed."
            }
            Self::HeifItemTableInvalid => {
                "The HEIF primary item or item table is missing, inconsistent, or damaged."
            }
            Self::HeifItemProfileUnsupported => {
                "The HEIF item inventory does not cover this box version or representation."
            }
            Self::HeifItemPropertiesInvalid => {
                "A HEIF item property or its association has an invalid index or range."
            }
            Self::HeifItemReferencesInvalid => {
                "A HEIF item reference is malformed, ambiguous, or points to an undeclared item."
            }
            Self::HeifDerivationCycle => "The HEIF derived-image item references contain a cycle.",
            Self::HeifItemLocationInvalid => {
                "A HEIF local extent is missing, invalid, or outside its data box."
            }
            Self::HeifItemConstructionUnsupported => {
                "The HEIF item uses an unsupported construction or does not declare a bounded length."
            }
            Self::HeifItemProtected => {
                "A HEIF item declares protection. Its payload is not available for extraction."
            }
            Self::HeifExternalResource => {
                "A HEIF item refers to an external resource. Its contents were not accessed."
            }
            Self::HeifInventoryLimit => {
                "The HEIF item inventory reached its item, extent, property, or relationship limit."
            }
            Self::ExrHeaderInvalid => "An OpenEXR header attribute, name or boundary is invalid.",
            Self::ExrProfileUnsupported => {
                "The OpenEXR version, flags or pixel storage profile are unsupported."
            }
            Self::ExrChannelListInvalid => {
                "An OpenEXR channel list is incomplete or has an invalid entry."
            }
            Self::ExrPreviewInvalid => {
                "OpenEXR preview dimensions and available RGBA bytes do not agree."
            }
            Self::ExrPreviewEncodingFailed => "The OpenEXR preview could not be encoded as PNG.",
            Self::ExrChunkCountInvalid => {
                "The OpenEXR chunk count is missing or disagrees with the stored geometry and compression."
            }
            Self::ExrChunkTableInvalid => {
                "An OpenEXR chunk offset table extends past the available bytes."
            }
            Self::ExrChunkPartInvalid => {
                "An OpenEXR chunk belongs to a different part than its table entry."
            }
            Self::ExrChunkCoordinatesInvalid => {
                "An OpenEXR chunk does not match its table entry scan line or tile coordinates."
            }
            Self::ExrChunkRangeInvalid => {
                "An OpenEXR chunk points into the headers, is missing or extends past the available bytes."
            }
            Self::ExrChunkOverlap => "OpenEXR chunk offsets or byte ranges overlap.",
            Self::ExrInventoryLimit => {
                "The OpenEXR part, channel, view, resource or chunk inventory reached its limit."
            }
            Self::WebpContainerInvalid => {
                "The WebP RIFF length, a chunk range or its padding is invalid."
            }
            Self::WebpImageInvalid => {
                "The WebP image chunks or coded dimensions disagree with the container."
            }
            Self::WebpAnimationInvalid => {
                "The WebP animation flag, controls or image chunks disagree."
            }
            Self::WebpFrameInvalid => {
                "A WebP frame rectangle, nested chunk or coded image size is invalid."
            }
            Self::WebpMetadataInvalid => {
                "A WebP metadata chunk is empty, duplicated or disagrees with the declared features."
            }
            Self::WebpTrailingData => {
                "The file contains bytes after the declared WebP RIFF container."
            }
            Self::ApngControlInvalid => {
                "An APNG animation or frame control chunk is missing, invalid or out of order."
            }
            Self::ApngSequenceInvalid => {
                "An APNG frame control or data sequence number is missing, repeated or out of order."
            }
            Self::ApngGeometryInvalid => {
                "An APNG frame has an invalid size or extends beyond the declared canvas."
            }
            Self::ApngFrameCountInvalid => {
                "The number of APNG frame controls disagrees with the declared frame count."
            }
            Self::ApngFrameDataInvalid => {
                "APNG image data is missing or assigned to the wrong frame."
            }
            Self::ApngFrameDecodeInvalid => {
                "The standalone APNG image representation failed bounded PNG decoding."
            }
            Self::PdfInputLimit => "The PDF exceeds the structure reader's input size limit.",
            Self::PdfParserLimit => "The PDF parser reached a stream-decoding limit.",
            Self::PdfParseFailed => "The PDF structure could not be parsed.",
            Self::PdfWorkerFailed => "The PDF structure worker stopped without a usable result.",
            Self::PdfReaderOutputLimit => "The PDF structure worker exceeded its output limit.",
            Self::PdfObjectIndexLimit => {
                "The PDF structure report lists only the first 256 objects."
            }
            Self::PdfPageIndexLimit => "The PDF structure report covers only the first 32 pages.",
            Self::PdfPageAncestorLimit => {
                "The PDF page hierarchy exceeds the inherited-property lookup limit."
            }
            Self::PdfPageTreeCycle => {
                "A PDF page points to an ancestor already inspected for that page."
            }
            Self::PdfPageParentUnreadable => {
                "An inherited PDF page property references an unreadable parent."
            }
            Self::PdfPageAnnotationLimit => {
                "The PDF structure report lists at most 16 links per page."
            }
            Self::PdfAttachmentCountLimit => {
                "The PDF structure report lists at most 24 attachments."
            }
            Self::PdfAttachmentSearchLimit => {
                "The search for PDF attachments reached its object budget."
            }
            Self::PdfAttachmentByteLimit => {
                "The PDF attachment exceeds the remaining decoded-byte budget."
            }
            Self::PdfAttachmentFilterLimit => {
                "The PDF attachment exceeds the permitted filter-chain complexity."
            }
            Self::PdfAttachmentUnreadable => {
                "The PDF attachment stream is missing or could not be decoded."
            }
        }
    }
}
