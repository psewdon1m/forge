# Content Redaction mask drafts

Each source representation has its own mask history. Rectangles use canonical pixel coordinates. Adding, removing, duplicating, expanding, undoing, or redoing a rectangle updates a draft in Core. Undo and redo move through up to 16 retained states, and a new edit from an earlier state removes the redo branch. A project can keep up to 1,024 mask drafts across saved and in-memory history.

By default, mask drafts live in memory until the project closes. **Keep mask drafts in this project** transfers the current history to the project's private workspace database. Turning it off removes the saved draft records and keeps them in memory until the project closes. Full project backups can include drafts saved with this option. The option controls project records and has no effect on the contents of an already created backup.

A draft belongs to one node, source version, and page or display state. Its binding includes the verified source digest, renderer, raster dimensions, and, for paginated sources, the unmasked pixel digest and runtime identity. Draft writes carry the revision of the state they edited. Changing the source or writing from an older draft view requires rereading the current preview.

When a verified page preview changes its approval binding, Core retires the document's active page approvals. The Outdated markers carry a new approval epoch and survive reopening the project. Verified Saver requires a complete active document plan, so it cannot reuse the preceding receipt. Returning to the earlier density or pixel layout still requires fresh previews and approval. Tokens issued before retirement cannot authorize that review.

A changed page geometry found during a publication render triggers the same retirement before the failed run returns. This also applies when the editor is closed. A run whose prepared artifact fails verification with the approved geometry is rejected without revoking a still-current approval.

**Copy to…** applies the selected rectangle to the chosen pages or all other states of the same source in canonical pixel coordinates. If any destination is out of bounds, the whole operation stops. A successful copy adds one undo step to each changed draft and revokes its approval. A destination with the same rectangle and a current approval keeps its approval.

Page and state thumbnails are small RGB previews of the canonical render. The open page supplies its thumbnail automatically. **Load thumbnails** prepares the rest in one private render session. The thumbnail count reflects available previews, and each page keeps its own approval status. Thumbnail loading is cancelable. If a batch reaches its resource limit or encounters a render error, the thumbnails already prepared stay available for that source.

**Find mask suggestions** reads the current, unmasked raster. EN/RU OCR uses the pinned local engine and suggests full lines that match the keyword. On Windows, local face detection suggests rectangles without assigning identities. The panel shows incomplete OCR and differences between visible OCR and a PDF text layer. The search and OCR labels live in the private review session. Choosing a suggestion adds its rectangle to the draft. Every representation still requires manual review and separate approval.

The final approval still requires a fresh matching preview and the current rectangles. Reopening an approval revokes the published-plan authority and retains its rectangles as a draft. Undo and redo never restore an approval. Public Data reports and generated files have no draft history, rectangle coordinates, or draft identifiers.
