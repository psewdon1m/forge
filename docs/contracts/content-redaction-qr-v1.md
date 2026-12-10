# Content Redaction QR review

Forge checks masks against the unredacted canonical RGB image. Static PNG and JPEG use the Core decoder. PDF, Office, static SVG, and raster sequences pass the selected page or display state from the isolated renderer through the private workspace. Core applies the proposed rectangles again and checks that their RGB digest matches the final preview before issuing an approval token.

The detector checks QR patterns in both polarities. It projects the symbol and its four-module quiet zone into page pixels and offers the enclosing rectangle. The projection adds a sampled-pixel margin. If the quiet-zone projection is invalid, the suggestion covers the entire canvas. [quircs 0.10.3](https://docs.rs/quircs/0.10.3/quircs/)

- A mask that intersects a detected symbol requires the union of the selected rectangles to cover its entire proposed region.
- When a selected symbol decodes, any other detected code with the same payload on that page or display state requires the same review. Forge uses a temporary digest for the comparison. Preview replies contain rectangles and review status. Approval plans and publication artifacts carry no QR payload or payload digest.
- An untouched code can remain visible. Suggestions require an explicit action, and every page still requires final approval.
- The detector samples canvases with a side longer than 1,600 pixels at reduced resolution. The editor reports the reduction. Exhausting the detector's candidate or region limit blocks approval. Small, distorted, damaged, or obscured codes may remain undetected. This method covers QR symbols and compares matches within one displayed representation.

Approvals created before QR review require a new final review. Existing masks remain available as drafts when the renderer, source, and geometry still match. Neither their previous approval tokens nor the previous PDF page plan can authorize a new publication.
