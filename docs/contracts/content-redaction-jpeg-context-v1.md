# Content Redaction JPEG context review

JPEG compression can affect pixels outside a rectangle around the sensitive content. A prior resize, blur, shadow, or reflection can extend that effect. JPEG stores component blocks with sampling factors. The current file cannot describe the full editing history that produced its pixels. [ITU-T T.81, Annex A](https://www.w3.org/Graphics/JPEG/itu-t81.pdf#page=28)

For a JPEG with masks that leave visible pixels, the reviewer inspects the final preview and confirms that they checked the area outside the masks. If any detail remains, the reviewer can enlarge a mask to cover the affected line or area and review the new preview. A union of masks that covers all pixels requires only the usual final approval. An unmasked JPEG also requires the usual approval for an unchanged canvas. Forge leaves the choice of what to redact with the reviewer.

Core computes coverage in the oriented canvas and requires the confirmation for the exact JPEG preview token. A missing confirmation returns `REDACTION_CONTEXT_REVIEW_REQUIRED`. A changed source, renderer, mask, or preview requires a new token. An older JPEG approval lacks the current review version and cannot authorize output. Its rectangles are available for review when the source, render profile and geometry match. Verified Saver checks the current approval again before release. The context review version stays in the private plan.

The independent PNG verifier checks the byte structure and exact pixels. The context review covers the operator's inspection of visible content. Remaining risks include details missed by the operator and information inferred from layout or external context.
