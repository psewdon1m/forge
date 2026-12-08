# Metadata Inspection PDF covering fills

Forensic v3 includes a `PDF covering fills` check alongside the existing PDF revision analysis. It reads the selected, verified source bytes and inspects page content streams in drawing order. A supported opaque fill over an earlier text anchor or an overlapping image extent can produce a `possiblePdfCoveringFill` finding with `hypothesis` confidence. The result identifies a candidate for review. Glyph bounds, recoverability, and the meaning of the underlying content require separate evidence.

## Supported drawing operations

- The worker reads page content streams in order and starts with the intersection of the inherited media and crop boxes. It applies the current transformation matrix and tracks graphics state across `q` and `Q`.
- It considers solid device-color rectangular fills. The applicable fill opacity must be one and the blend state must be supported. Outline-only paths and known translucent fills do not count as covers.
- A simple rectangular `W` or `W*` clip takes effect after the current path ends. The worker intersects later paint with that clip and restores the previous clip with the graphics state. Complex paths and text clipping produce partial coverage.
- For painted text the worker checks the first glyph's nominal origin when its text matrix is known. It applies text rise, line moves, and leading `TJ` adjustments for supported horizontal fonts, including horizontal scaling. It does not read glyph outlines or derive the advance after painted text. A later glyph operation whose origin depends on an unknown advance produces partial coverage.
- For image XObjects it compares the visible, axis-aligned rectangle with later fills. Partial overlap can be a finding. It does not decode the image or inspect the content of its pixels. Form XObjects, inline images, annotation appearances, optional content, complex paint and unsupported graphics state can make the check partial.

[PDF 1.7 specification, graphics and text operators](https://opensource.adobe.com/dc-acrobat-sdk-docs/standards/pdfstandards/pdf/PDF32000_2008.pdf#page=120)

## Evidence and limits

The private finding contains a page number, an operation ordinal, a rectangle in default page user space and counts of earlier text and image operations. It excludes recovered strings and pixel data. Public Forensic reports expose an aggregate and omit those private coordinates and source identifiers.

Input is limited to 8 MiB. The worker uses bounded PDF stream decompression, inspects up to 32 pages and 128 content streams per page, and limits page content to 2 MiB and 16,384 operations. It stores up to 1,024 prior paint marks per page and 128 findings for the document. The existing worker launcher bounds the response to 128 KiB and the run to five seconds, with process limits on Windows and an address-space limit on Unix. Encrypted content is unsupported. Malformed or unsupported page constructs and exhausted budgets produce explicit coverage states.

`Complete` describes the supported drawing-order check. It does not establish that the document has no overlay, alternative representation or recoverable information. Content Redaction and Saver use their own independent validation for publication.

Privacy Risks shows the finding as a hypothesis and offers a path back to Forensic. The risk record carries a reference to the finding and excludes its coordinates. A fresh reconstruction is a proposed action. Publication still follows the workflow's policy and verification steps.

Forensic v3 updates the reader stamp. The cache invalidates a previously saved v2 report even if the source digest remains the same. The Windows release rehearsal runs `metadata-pdf-exposure-windows.mjs` and requires `inspectorPdfCoveringFills` in release evidence.
