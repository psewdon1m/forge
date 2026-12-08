# EXIF thumbnail appearance in Forensic

Metadata Inspection compares the primary image and embedded EXIF JPEG thumbnail for supported JPEG and still PNG inputs. It walks the primary JPEG segments or CRC-checked PNG chunks, uses the shared EXIF thumbnail locator, and preserves the checked thumbnail byte range and SHA-256. The comparison happens on the verified source bytes used for the Forensic report. It reads locally and leaves the source untouched.

The comparison uses bounded native decoders and a common 32 × 32 pixel grid. It compares source pairs with compatible aspect ratios, default orientations and matching color profile declarations. Transparent samples are composited over white for the comparison. Ambiguous EXIF, invalid preview data, unsupported color declarations, an explicit non-default orientation, and different aspect ratios have separate coverage explanations. Animated PNG with an EXIF thumbnail requires its own representation review.

A substantial localized and overall difference produces a possible alternate-appearance finding. Private evidence records the source range, thumbnail hash, both dimensions and change metrics. A matching sample grid or an absent finding leaves finer differences outside the comparison. The finding makes no claim about how the versions were created, what was removed or whether either view contains sensitive material. Public Data and JSON expose the Forensic finding count. The source names, byte ranges, thumbnail hashes and similarity metrics remain in private inspection.

This comparison does not change the separate embedded thumbnail extraction or any Cleaner, Redaction or verified publication profiles.
