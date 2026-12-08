# Camera RAW sensor SDR profile

Safe and Uncompromising Metadata Cleaner and Content Redaction use the same isolated camera RAW decoder. Inputs must fit the 128 MiB source budget, decode in strict mode without warnings, and produce a sensor frame. The worker disables embedded preview fallback. It develops the camera crop to sRGB SDR and applies its display orientation. Crops above 16 million pixels request the decoder’s half-size mode. The resulting canvas must fit the 16 million pixel and 19,200-pixel-per-side worker limits.

Content Redaction uses the resulting opaque RGB canvas for mask coordinates, final preview and publication. Approval binds the versioned RAW renderer, source SHA-256, output dimensions, mask rectangles and final PNG digest. An unsupported or corrupt sensor frame stops preview and approval. A source or mask change requires a new approval.

Verified Saver checks the resulting PNG and its RGB digest before publication. Original sensor data, embedded images and camera metadata stay with the source.
