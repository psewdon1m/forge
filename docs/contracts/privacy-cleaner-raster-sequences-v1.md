# Metadata Cleaner raster sequences v1

Safe and Uncompromising use the same reconstruction and verification path for these inputs. Existing Balance and Full workflows retain their format adapters until the user applies the migration.

| Recognized content | Verified output |
| --- | --- |
| Static PNG or WebP | One opaque RGB8 PNG |
| Animated PNG, including `.apng` or `.png` | One image-only PDF page for each displayed state, with a separate default image first when the source provides one |
| Animated WebP | One image-only PDF page for each displayed state in source order |
| GIF | One image-only PDF page for each displayed state, including a one-state GIF |
| [Supported TIFF and BigTIFF](privacy-tiff-sdr-v1.md) | One opaque RGB8 PNG for one page, or one image-only PDF page per source page |

An animation with one state remains a PDF. PDF pages retain the rendered canvas geometry (0.75 points per pixel). The renderer applies the supported frame blend and disposal operations before capturing each state. The APNG default image is captured separately when it sits outside the animation, and the animation starts on a cleared canvas. WebP uses a transparent canvas and treats the optional animation background color as a viewer hint. The renderer composites transparency over white using its 8-bit sRGB rules. Other viewers may use a different background or blending precision. [W3C PNG Third Edition](https://www.w3.org/TR/png-3/) · [RFC 9649 WebP](https://www.rfc-editor.org/rfc/rfc9649.html#section-2.7.1.1)

PDF output loses playback timing and loop counts. Rebuilt PNG and PDF files exclude source metadata, signatures, frame bitstreams and hidden RGB beneath transparency. Visible content remains in the output and can contain private information. The Cleaner card describes expected format changes before execution. The Data output records the verified output format and number of pages or states for sequence PDFs.

## Verification and publication

1. The isolated raster worker inventories and renders the verified source version as bounded ordered RGB states. The same staging path operates for eligible members of an explicitly enabled ZIP rebuild. The desktop encoder receives the raster packet rather than the source image or compressed frame data.
2. Core reconstructs the expected ordered state list from a verified source snapshot. Each PDF expectation binds the page geometry and RGB SHA-256; the prepared file also identifies the source SHA-256. Current Desktop supplies the packet SHA-256, which Core checks again before accepting the PDF candidate.
3. The independent image-only PDF worker checks the output container, page count, exact geometry and each decoded RGB digest in order. Static PNG is independently decoded and checked against its expected opaque RGB digest. The normal Verified Saver policy accepts these existing verified PNG and PDF profiles. ZIP publication also requires the matching verified archives policy and the ZIP member verification pass.

The sequence profile uses inputs of up to 32 MiB and at most 128 states, including the APNG default image when separate. The worker bounds decoded packets to 128 MiB, individual states to 16 million pixels and both dimensions to 19,200 pixels. Unsupported color or orientation metadata, unrecognized WebP chunks, malformed frame inventories, ambiguous GIF Plain Text extensions and exceeded budgets produce refusal. A failed sequence cannot publish a poster-only PDF. Failed inputs suppress the complete batch Signal, and remaining verified outputs can be inspected in the project.
