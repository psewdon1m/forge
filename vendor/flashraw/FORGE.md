FlashRAW 0.5.0 from crates.io, with its upstream MIT and Apache-2.0 licenses.
The local source adds a Preserve highlight mode so Forge can use FlashRAW's
camera calibration and reconstruction without clipping white-balanced samples.
The original default remains Clip for display-only decoding.

The local manifest includes the library target. `cargo fmt --all` formats
the vendored sources using the workspace toolchain.

Upstream archive checksum (SHA-256):
97f8b25f4efb71a8ab14ade19014ee1f37184594864eebf6252f3344e6551a24
