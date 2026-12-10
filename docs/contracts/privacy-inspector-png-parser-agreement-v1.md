# Metadata Inspection PNG and APNG parser agreement

Forensic v5 compares a PNG snapshot with the format-specific RGB8 verifier and the independent `png` decoder. The verifier reads the exact published profile, checks the chunk CRCs and sequence, restores all rows and verifies that compressed streams and IEND consume the complete input. The decoder independently reads the size, frame control, default image and decoded bytes. For the full-frame APNG profile, both readers account for an optional separate poster and every animation frame. Pixel digests are compared in display order within the profile.

Forensic records differing dimensions, animation frame counts, poster roles, pixels or parser acceptance. For a count conflict it can compare the decoder's report with the number of correctly framed and checksummed frame-control chunks. The report records measured disagreement as `observed`. Reader failure produces partial coverage and a checked encoding outside these strict profiles gives `unsupported`.

The comparison is limited to an 8 MiB source, at most 128 display states including the poster, up to 8,388,608 pixels per state and 64 MiB of decoded RGB. RGBA, general ancillary chunks and composited APNG subrectangles are handled by the separate Structure readers. The worker operates on verified snapshot bytes under the local process and time bounds.

Privacy Risks links the measured finding back to Forensic. Public Data and reports include aggregate counts. This check does not edit the source or authorize publication. The independent verifier keeps comparing every actual output pixel digest and the exact geometry and playback plan against the approved values before a receipt can be issued.

`inspectorPngParserAgreement` is required by the Windows release rehearsal. Controls cover verified PNG, verified APNG with and without a poster, disagreement at IEND, a frame-count disagreement, a broken CRC, unsupported encodings and a decoding budget limit.
