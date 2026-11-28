# Rust upstream notices

Some locked crates omit license files from the registry tarball.
`upstream-notices.json` records those exact crate versions, the upstream source of each notice, and the SHA-256 of its checked-in bytes. For source files that cite standard licenses, the referenced legal text is included alongside the upstream notice.

Packaging copies these files only when a locked crate ships without a license file. The package notice index records the actual filenames and their digests.
