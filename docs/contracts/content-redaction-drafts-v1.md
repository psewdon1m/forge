# Content Redaction mask drafts

Each source representation has its own mask history. Rectangles use canonical pixel coordinates. Adding, removing, duplicating, expanding, undoing, or redoing a rectangle updates a draft in Core. Undo and redo move through up to 16 retained states, and a new edit from an earlier state removes the redo branch. A project can keep up to 1,024 mask drafts across saved and in-memory history.

By default, mask drafts live in memory until the project closes. **Keep mask drafts in this project** transfers the current history to the project's private workspace database. Turning it off removes the saved draft records and keeps them in memory until the project closes. Full project backups can include drafts saved with this option. The option controls project records and has no effect on the contents of an already created backup.

A draft belongs to one node, source version, and page or display state. Its binding includes the verified source digest, renderer, raster dimensions, and, for paginated sources, the unmasked pixel digest and runtime identity. Draft writes carry the revision of the state they edited. Changing the source or writing from an older draft view requires rereading the current preview.

The final approval still requires a fresh matching preview and the current rectangles. Reopening an approval revokes the published-plan authority and retains its rectangles as a draft. Undo and redo never restore an approval. Public Data reports and generated files have no draft history, rectangle coordinates, or draft identifiers.
