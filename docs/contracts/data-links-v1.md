# Data Links v1

Space stores a link's UUID, source node and port, target node and port, data type, contract version and read-only access. Core resolves port declarations against the current project. It rejects missing endpoints, unknown or incompatible ports, duplicate and self-links, full ports with multiple inputs, and directed cycles. Unknown Plains can retain existing link shapes in project snapshots. They cannot start a new link or serve data without a registered provider.

| Plain or asset | Outputs | Inputs |
| --- | --- | --- |
| Image file | `files` FileCollection, `images` ImageCollection | |
| TXT or Markdown file | `files` FileCollection, `text` TextContent | |
| Other file | `files` FileCollection | |
| Note | `text` TextContent | `text` TextContent, 8 |
| Checklist | `text` TextContent, `completions` ChecklistCompletionRecords | |
| Dataset | `rows` TabularData | `data` TableSource, ColorPalette, ChecklistCompletionRecords or MetadataCollection, 16 |
| [Schematic](scheme-v1.md) | `graph` GraphData (Data) | |
| [Web](site-profile.md) | `url` TextContent | |
| Sources | `links` LinkCollection, `linkCount` TextContent | `links` TextContent or LinkCollection, 64 |
| Link Inspection | `report` MetadataCollection (Report) | `links` TextContent or LinkCollection, 64 |
| Cinema | `batch` FileCollection (Batch), `patch` FileCollection (Archive), `signal` Signal | `url` TextContent, 1, `trigger` Signal, 1 |
| Documentation | `files` FileCollection (Batch), `archive` FileCollection (Archive), `exportPath` ExportPath, `signal` Signal | `files` FileCollection, ImageCollection, GraphData or TextContent (Assets), 64, `trigger` Signal, 1 |
| Terminal | `signal` Signal on exit code 0 | `files` FileCollection (one .py file or Editor Files), 1, `trigger` Signal, 1 |
| Indicator | | `trigger` Signal, 1 |
| Gallery | `images` ImageCollection, `imageCount` TextContent, `totalSize` TextContent | `files` FileCollection or ImageCollection, 64 |
| Directory | `fileCount` TextContent, `folderSize` TextContent, `files` FileCollection | |
| Palette | `palette` ColorPalette | `images` ImageCollection, 1 |
| Metadata Inspection | `metadata` MetadataCollection | `files` FileCollection or ImageCollection, 1 |
| [Metadata Cleaner](#metadata-cleaner) | `files` FileCollection, `data` MetadataCollection, `signal` Signal | `files` FileCollection or ImageCollection, 64, `trigger` Signal, 1 |
| Comparison | | `sources` supported File or Gallery media, 64 links |
| Editor | Exported File card | `images` ImageCollection, 1 |
| [Research](source-provenance.md) | `sources` ResearchSources | `sources` FileCollection, ImageCollection or TextContent, 64 |
| [Intelligent](model-context.md) | | `context` ColorPalette, ResearchSources, TabularData, GraphData or TextContent, 32 |

Drag an output handle to an input handle in Space or use the **Links** form with the keyboard. A new connection to a single-input port replaces its previous link in one revision. Undo restores the previous link and its ID. Deleting a referenced object removes its links from the active graph. Copy and Paste preserve internal links among copied nodes with new IDs. Historical snapshots retain the removed links.

Incoming branches at a shared port join at right angles. Click a connection while holding Ctrl or right-click it and choose **Remove link** to disconnect it. Undo and Redo restore or repeat the change.

## Link reports and revision outputs

Link Inspection checks addresses locally. Page inspection requires confirmation and uses an isolated session. Report supplies Dataset with one sanitized summary row per link and separate sheets for available details, coverage, findings, network events, redirects, page observations, actions, QR, catalog and repository data. Run ID and link number connect the sheets. CSV and TSV export the selected sheet, XLSX exports the workbook and Signal produces one CSV per sheet. Original URLs, private values, page text and captures stay out of the report. Metadata Inspection has a separate Data → Dataset option for including private file details in linked sheets and exports.

Terminal accepts a Python file directly or through Editor. Save in Editor to publish a UTF-8 script of up to 256 KiB. The project restores saved code for the same node and source version. Only an incoming Signal starts Terminal. Approval covers the exact bytes, interpreter, project and node for the current session. A failed, declined or stopped run ends the branch. Logs and project history record the outcome without console contents.

Documentation publishes individual Assets files on Batch. Archive keeps Directory paths, including through Pool, and places individual files at the ZIP root. Include .forge adds a restorable snapshot. A .forge snapshot contains canvas data and asset references. Cinema publishes the current video’s Markdown and PNG files on Batch. Its Archive port retains the stored identifier `patch` and supplies the most recent ZIP across all videos. Connect the corresponding Signal output to Saver to save a completed archive.

## Source reads

Collection reads are scoped to a live link and its target. They return metadata pages of at most 100 entries and a source revision. A caller can pass that revision on the next request. Core returns `SOURCE_CHANGED` if the source changed. Text reads return bounded text with a revision. Reads of managed text verify its persisted hash. A Gallery link grants access to the ordered members of its port across all pages.

The Dataset `rows` port exposes the complete workbook through `linkedDataset`. It returns every sheet in workbook order, including live Palette, Checklist and Metadata worksheets, with cell values, types, and attachment references at the verified source revision. [Dataset](dataset-v1.md)

A Note displays incoming TextContent values on Space below its own text. Its Text output starts with its saved text and appends the current inputs in link order, including text composed by upstream Notes. Directory and Gallery metrics carry their labels and units when forwarded by a Note. Linked values are read-only and the composed output is limited to 256 KiB. Displayed links update when the project changes. On a visible Space, Directory values also refresh through chains of Notes after external file changes. Web quotes forwarded through a Note still require explicit approval in Intelligent.

Gallery imports PNG, JPEG, TIFF, HEIC, PSD, camera RAW, WebP, GIF, OpenEXR, WebM, MP4, MOV and MKV through the file picker or by dropping files into Gallery. ProRes is accepted in QuickTime or Matroska containers. Its version digest covers the ordered logical asset IDs and immutable versions. Reordering, removal or adding a member creates a new revision. Changes to a separate file card leave its earlier referenced version available. The `images` port preserves image order and uses the complete Gallery revision. `imageCount` returns the number of images as decimal text. Palette uses the first frame of GIF images, the rendered pixels of EXR and RAW files, and records the count of skipped videos. Existing `files` links remain readable and retain their original scope. [Gallery media](file-lifecycle.md#gallery-and-file-video)

The Gallery `totalSize` output returns the sum of the original file sizes for all members, including videos, as unsigned decimal bytes. An empty Gallery returns zero. Links reflect the current Gallery membership.

Connect a supported File card, the Images output of another Gallery or the Files output of a Directory to Gallery's **Files** input. Connecting adds a snapshot of the media in one undoable edit. Existing project assets are referenced by version. A Directory connection copies supported media from the selected folder and its subfolders, within the file and batch import limits. Gallery retains added items after the connection is removed.

### Directory

Directory starts at the project root on Windows. Inside the Directory tree, **Use for preview and outputs** sets the folder for both the Space preview and all three links. The preview lists immediate entries. The links include regular files in the selected folder and all of its subfolders. `fileCount` returns the count, and `folderSize` returns the total logical size in bytes. Both values are unsigned decimal text without separators or units. `files` returns the same files in deterministic order by project-relative path.

If the selected folder becomes unavailable, the preview and all three outputs report it as unavailable. To change the scope after deleting a selected folder, choose another folder with **Use for preview and outputs**.

**Exclude from indexing** stores a project-relative folder path on that Directory card. The Space preview omits the folder, and all three outputs skip its entire subtree. **Include in indexing** removes that rule. A child stays excluded while an ancestor rule applies. If the selected folder is excluded, the selection is retained and the outputs return an empty collection and zero totals.

On Windows, file changes in the active project trigger a metadata refresh in expanded Directory branches and visible Space previews. A branch that stays collapsed is read when opened. Returning to Space also refreshes the selected folder. Visible views retry periodically if a filesystem notification is missed.

Forge storage (`.forge`, `assets` and `.archive`) is excluded. Junctions, hard links, unreadable entries and folders beyond 32 levels contribute an unavailable count to `files` and are omitted from both totals. The `files` collection supports up to 5,000 visited entries. Each browsed folder or folder in that collection supports up to 2,000 entries. The scalar totals scan all supported entries in bounded batches without either listing cap. Ordinary files with an unrecognized extension are listed as Other.

Tree and Space preview listings use filesystem metadata for just the requested folder. The two scalar outputs accumulate counts and bytes without building a file collection. Recursive reads reuse the open parent directories as they walk into children. Content verification runs for selected operations and verified `files` reads.

A Directory file identity comes from its relative path within the project. Its version adds the Windows handle fingerprint, including file ID, size, modified time and ChangeTime. Collection cursors are invalidated when the ordered versions or unavailable entries change. Reading pins the ancestor directories and opens the file with shared reading only. It checks the handle before and after bounded copying and records SHA-256 after a successful read. Historical previews also check the recorded digest. The current link, collection revision and selected version identify the source for the read.

## Reference Monitor

Reference Monitor is a Space source with an Image output and zero inputs. It provides one immutable full-range 1920 × 1080 RGB PNG with a 16-bit sample depth and an sRGB tag. The chart has RGB and CMY patches, an eleven-step encoded grayscale wedge, a 1920-sample encoded ramp, reference black and white, and a middle-gray patch. Middle gray represents 0.18 in linear light. Its stored sRGB code is 30235 out of 65535. The chart is a Forge test pattern inspired by color bars. Its full-range SDR values represent relative light and do not specify physical display luminance. [sRGB transfer function](https://www.w3.org/TR/css-color-4/#color-conversion-code) · [PNG sample depth and sRGB metadata](https://www.w3.org/TR/png-3/)

The preview and the expanded Plain read the same registered image as the Image output. An unchanged Pipeline branch preserves the original PNG. Pipeline processing and the exposure monitors accept the original 16-bit RGB samples without an intermediate 8-bit conversion. The original is stored with the project and included in its backup. Run tests/reference-monitor-desktop.mjs to exercise the ports and image transfer.

## Exposure monitors

Connect an image or video to **Media** on False Color Monitor, Stop Zone Map Monitor or Zebra Monitor. Connect **Files** from Editor to measure the edited still or the latest rendered video. Automatic mode uses Forge's available frame samples. On stills, **Native RGB** lets you declare the transfer function, primaries, signal range, bit depth, alpha and signal stage. Video measurements use the decoded display frame.

| Monitor | Metric | Interpretation |
| --- | --- | --- |
| False Color | Luma on a nominal 0–100 IRE scale | Choose fixed zones, spectrum, custom zones, RED KOMODO Video IRE or ARRI LogC. Zone lower bounds are inclusive and upper bounds are exclusive. Statistics lists the boundaries and counts unmapped pixels. ARRI profiles require matching native pre-LUT LogC samples and an eligible exposure index. A mismatch falls back to fixed signal zones. |
| Stop Zone Map | `log2(linear luminance / middle gray)` | The default gray reference is 0.18. The default anchors run from −6 through +6 stops. Midpoints separate adjacent zones and the top anchor is included. Black, below palette and above palette have separate colors and counts. Zero luminance has undefined EV and appears as −∞ in the maps. Measured minimum, maximum and percentiles use finite values. Display frames yield display-relative stops. Scene-relative readings use linear or suitable declared pre-LUT samples. |
| Zebra | Two independent IRE rules | Each rule can use luma, an individual RGB channel, any channel or all channels. Above, below and inside include their threshold or bounds. Outside is strict. Stripe direction is set per rule and period is measured in source pixels. Zebra 2 draws over Zebra 1 where stripes overlap. Counts and coverage include every matching pixel. |

The monitor identifies the active signal transfer, primaries and range. Decoded frames use sRGB with Rec.709 luma coefficients. Scene-linear inputs use sRGB encoding for the IRE display and linear luminance for stops. Signal limits compare samples with the configured boundaries. Boundary saturation counts pixels with any RGB channel exactly at the normalized black or white code. Known source clipping and noise measurements require scene-linear or suitable declared pre-LUT samples plus a reference supplied by the user.

The RED KOMODO Video IRE preset uses the manufacturer's published integer bands. Forge rounds fractional IRE to the nearest integer with half-step ties rounded upward and uses its own display swatches. [RED KOMODO operation guide](https://docs.red.com/955-0190_v1.5/955-0196_V1.5%20Rev-A_RED_PS_KOMODO_Operation_Guide/Content/4_Menus/Monitor/False_Color_Video_Mode.htm)

**Analysis area** selects a rectangle or a single source pixel. Statistics report pixels outside the area separately from exclusions inside it. All three monitors exclude fully transparent samples and samples with invalid signal. **Opaque pixels only** also excludes partially transparent pixels. Click an image to share a pinned pixel across exposure monitors on the same media or Pipeline stage.

**Statistics and export** offers an overlay PNG, statistics JSON and binary pixel maps. The statistics and map headers include the settings, actual analysis color space, pixel bounds and classification rules. The maps start with `FEM1`, a little-endian 32-bit length and a UTF-8 JSON header, followed by the arrays described by that header. Offsets are relative to the start of the array data. Zebra and special stop states use the per-pixel flags. Monitor settings can also be saved and loaded as a profile for the same monitor type.

**Wavelength Monitor** uses Media on Space and Image, Media A or Media B in Pipeline. It linearizes decoded display sRGB, converts to CIE XYZ and intersects the CIE 1931 2° spectral locus from D65. The chart bins interpolated intersections into 5 nm bands from 380 to 780 nm. These are colorimetric estimates from RGB. The physical spectrum of the light cannot be recovered from the frame. [CIE 1931 spectral locus, CC BY-SA 4.0](https://doi.org/10.25039/CIE.DS.mifmy4x4)

Preview uses up to 65,536 stratified source samples without averaging their RGB values. Exact reads every pixel in the selected area of the full-resolution decoded frame or Pipeline output. Spectral, Neutral, Purples, Undefined and Excluded sum to the sample count. Black and pixels below the optional minimum linear luminance are Undefined. Neutral includes achromatic pixels and colors within the chosen xy distance from D65. Colors that hit the purple boundary are counted as Purples. Fully transparent samples are Excluded. Pixel counts outside the selected area are reported separately. Nonzero-alpha pixels count once.

Pixel count divides each band by the number of samples in the analysis area. Luminance weighted divides the sum of the band's linear sRGB Y by the sum of Y across non-excluded samples in that area. The category counts always use pixels. Smoothing affects the plot only. The plotted peak, cursor and source pixel inspection read the unsmoothed analysis.

## Palette

An active ImageCollection input supplies the images. The Palette card saves an even target count from 2 through 20. Forge calculates automatically when the source, link or count changes. Empty collections and collections without visible pixels produce a successful empty result. Sources with fewer distinct colors can yield fewer swatches than the target.

The Palette view presents each color's share, HEX, RGB and approximate CMYK values. The grid shows four columns and fits two rows of 3:4 cards before scrolling. Further rows are reachable by scrolling the same grid. Space shows adjacent columns in descending share order, with widths proportional to their shares. Both views use the current result. Intelligent receives the same swatches through the ColorPalette port.

`forge.palette.srgb-clustering.v3` converts samples to sRGB. PNG uses SDR RGB `cICP`, embedded `iCCP`, explicit `sRGB`, then legacy `gAMA` and `cHRM` in priority order. Range expansion uses the encoded PNG sample depth. Legacy gamma-only files use sRGB primaries, and legacy chromaticities-only files use the sRGB transfer curve. Untagged PNG defaults to sRGB. JPEG and WebP use an embedded ICC profile or the decoder's color space. PQ and HLG PNG require tone mapping and return `COLOR_PROFILE_UNSUPPORTED` in this version. [PNG color chunk precedence](https://www.w3.org/TR/png-3/#color-spaces)

Each image contributes up to 16,384 evenly spaced pixel samples. Color conversion and alpha weighting retain 16-bit samples until quantization of the sRGB swatches. If every regular sample is transparent, a scan checks for a visible pixel. Fully transparent pixels contribute zero. Other pixels contribute in proportion to alpha. Each nonempty image has the same aggregate weight. Forge refines weighted cluster centers in the bounded RGB histogram. Each swatch's share comes from assigning histogram bins to the closest displayed sRGB color. The same files and color count give repeatable results. Changing the count can change the centers and their shares. Shares are expressed in basis points and sum to 10,000 for nonempty results.

Successful runs store the target ID, source link and port, ordered source revision, exact asset IDs and version IDs, source and result SHA-256 digests, algorithm ID, selected color count and UTC time. The SQLite write publishes the summary and data together. Retrying the same operation with the same request returns the stored result. Cancel before publication discards the in-flight calculation. A cancel or failure keeps any previous success. Source, link, algorithm and saved color-count changes make earlier results stale. A disconnected or missing source gets an unavailable status with its latest check time. Immutable history and per-file palettes remain readable through Core.

Earlier Palette results retain their original digest and history. Opening them with v3 marks them stale. A new calculation uses the same inputs and stores a separate v3 result.

## Metadata Cleaner

The Cleaner runs on a signal or from its Space card. It passes temporary files with their exact original names and formats. Its live Data worksheet lists status, removal counts and the coverage of each adapter. A failed file is withheld and stops the completion signal.

TIFF, writable RAW variants and HEIC use ExifTool to remove targeted EXIF, GPS, XMP and IPTC. RAW sensor calibration and proprietary camera metadata stay with the image. PSD cleaning removes document image resources such as EXIF, IPTC and XMP while keeping layers. OBJ, glTF, GLB, ASCII and binary FBX, USD, USDZ, Ogawa Alembic and STEP clean supported scene or archive metadata without converting the file format. Binary USD uses OpenUSD via `FORGE_METADATA_USDCAT` or an interpreter with `usd-core` via `FORGE_METADATA_USD_PYTHON`.

## Metadata Inspection

Connect the `files` port of a File or Directory, or the `images` port of a Gallery or image, to Metadata. **Calculate** verifies readable files and records the source revision, algorithm, UTC calculation time, SHA-256 result digest, and ordered file and version IDs. The file table pages up to 100 rows. Directory files larger than 128 MiB or beyond the run's 512 MiB reading budget are listed with an explanation. Managed text and valid Directory TXT/Markdown up to 256 KiB show their UTF-8 encoding. A damaged Directory image header is reported on its own row.

The Metadata inspector detects the format from file headers or verified text and container structure. It accepts a File, Gallery or Directory link. Formats beyond the managed File import list can be inspected through a Directory link. Fields identify their origin as **Embedded**, **Filesystem** or **Derived**. Filesystem dates refer to the project file or managed copy. Camera capture dates and document dates come from embedded tags. The read-only attribute reports the filesystem flag. Space and the inspector share an automatically refreshed result for the connected source. The hero on Space shows the first file and the collection count once the current result is available. Source changes, including changes to connected Directory files, refresh the result while Space or a Metadata inspector is open. Multiple files appear in a narrow left list with continuous scrolling. The selected file and collection overview use the right panel.

The selected file gets a thumbnail where available. The inspector shows the first page of a PDF up to 24 MiB, still images, video frames, audio cover art or a waveform, DOCX and ODT thumbnails or text, a table sample, a text excerpt, archive entry names, or a font sample. PDF pages are rendered locally. A workbook preview starts at the first populated area. Video and audio previews use the local FFmpeg decoder.

`forge.metadata.file-inspector.v4` reads native image headers and EXIF, WAVE/BWF and FLAC headers, PDFs and PDF-compatible AI, ZIP/OOXML/ODT structure, CSV/TSV, JSON, SVG and SVGZ, EPS bounds, PE headers and OpenType/TrueType name tables. It can use ExifTool for additional camera, IPTC, XMP, ICC and format-specific tags, FFprobe for audio and video streams, and 7-Zip for archive listings. Forge runs extractors as separate processes with bounded output and deadlines. FFprobe and FFmpeg receive seekable, read-only handles for supported videos up to 1 GiB. Forge checks managed video checksums in chunks before probing streams or decoding a poster. Video posters appear in the inspector and in the hero on Space.

The first scan verifies full-file checksums within the reading limits. A Directory file above 128 MiB or outside the 512 MiB full-reading budget retains filesystem and header fields. FFprobe can still read supported media through a verified file handle. Cached results are reused when the linked file version, filesystem stamp, prefix and tool versions match. Result history preserves previous snapshots. The collection overview derives size and format distributions, image dimensions and orientation, camera and lens frequency, capture months, profiles, location availability and equal verified checksums. Signals missing from an individual file remain absent or are reported as inspection issues.

On Windows x64 the development command `node scripts/stage-metadata-tools.mjs` verifies and stages the optional ExifTool and FFprobe builds. The development launcher discovers those tools automatically. An installed Forge uses trusted executables on PATH, in the Core executable's `metadata-tools` folder, or at absolute paths in `FORGE_METADATA_EXIFTOOL`, `FORGE_METADATA_FFPROBE` and `FORGE_METADATA_7Z`. FFprobe requires seekable `fd:` input support. [ExifTool formats and tags](https://exiftool.org/) · [FFprobe documentation](https://ffmpeg.org/ffprobe.html).

EXIF coordinates are hidden by default. **Show EXIF location** requests a fresh verified read of one specifically selected version in the latest current result. Core checks the live link, ordered source revision, result ID and version membership before returning coordinates. The ordinary table and persisted result can indicate coordinate availability. Latitude and longitude remain outside the result, history, and general metadata reads. Source replacement or detachment revokes access via the old result. Older results remain available for the previously calculated file fields. Original managed images retain their original bytes, including embedded EXIF.

`forge.metadata.file-inspector.v8` verifies live Editor outputs directly and identifies them as Editor output. Attached pictures get their own count and image fields. Video frame rates describe video tracks, and container and track creation times have separate labels. FBX recognition covers binary and ASCII headers. USDZ recognition checks the first stored and aligned layer and reports its name and format alongside the archive entries.

**Origin → Show import source** reveals the first and latest available local observations for the selected asset version. Forge records the original filesystem dates and Windows `Zone.Identifier` before importing. Source refresh can record attribute changes independently of the asset's content revision. Observations live in the desktop profile and stay out of Dataset worksheets.

**Raw tags → Run Deep scan** verifies the selected version and requests structured ExifTool tags and FFprobe streams, chapters and programs where applicable. Values supplied by a selected ExifTool tag can open that tag from the standard view. **Export raw JSON** saves the separate Deep report. Named location fields are excluded from its cache and export. The regular **Show EXIF location** control still reads coordinates on demand. Deep reports distinguish unavailable analyzers, skipped input and output limits, timeouts and failed reads.

## Comparison

Connect at least two visual files using the Media input. File, Gallery, Pool and compatible Editor outputs can provide media. Compare two still images, two videos, or a still and a video. Supported stills include JPG, PNG, TIFF, RAW, HEIC, PSD, WebP and vector artwork. The sidebar selects files A and B. Use side-by-side, horizontal and vertical wipes, or an opacity overlay. The two inputs have separate guide and flip controls. Scroll to zoom both files around the pointer, drag to pan, or press Space twice to fit. In a mixed pair, playback and seeking affect the video. For two videos, the timeline synchronizes playback. Space shows the selected pair with muted playback. The viewer follows the connected versions, including the last render available from a video Editor. [Vector artwork](file-lifecycle.md#vector-artwork)

### Legacy analysis records

The earlier analysis APIs retain access to saved text and pixel results. The current Comparison workspace shows the live media pair.

`forge.comparison.documents-and-pixels.v2` compares notes, TXT, Markdown and extracted document text. It normalizes CRLF to LF and tracks whether the final line has a newline. TXT and Markdown accept up to 256 KiB per file. DOCX and PDF accept up to 8 MiB per file and 64 KiB of extracted text. PDF uses the isolated text worker with the existing time, page and memory limits. DOCX opens `word/document.xml` from the validated package, reads WordprocessingML body paragraphs and table cells in document order, and treats tabs and explicit breaks as text. The extraction skips deleted and moved-from text. Styles, layout, headers, footers and graphics are outside the text result. A document with no extracted text reports an error and preserves prior results. [PDF worker limits](source-provenance.md#local-pdf-text-extraction)

The line aligner uses a deterministic four-million-cell budget and preserves the shared prefix and suffix. If the middle block exceeds the budget, the result identifies that block as removed and added. Diff pages include line numbers and up to 100 rows.

PNG, JPEG and WebP pairs display verified previews side by side. Equal decoded dimensions of up to four million pixels also produce an exact count of changed pixels and a scaled difference mask. A dark pixel marks a change. The comparison uses the decoded RGBA values at each coordinate, compares alpha and ignores RGB where both pixels are fully transparent. Each input has the normal 128 MiB file and 40 megapixel decode limits. Different dimensions and larger images keep the side-by-side view and show why the mask is unavailable.

The result records both exact versions and source links. Opening an image or mask in history requires that the same live links still give access to the recorded inputs. Removing an item or link revokes the corresponding preview and the pair's mask. A changed input revision marks the result stale. Earlier `forge.comparison.lines-and-images.v1` records open with their original line or side-by-side result. Project ZIPs retain analysis summaries and text diffs. The mask is regenerated from the verified image versions on request.

Palette, Metadata and legacy Comparison results share immutable run records, operation replay validation, source status, history and the cancellation boundary.

Run `node tests/comparison-formats-desktop.mjs` to verify DOCX and PDF text, an empty PDF failure, exact changed pixels, restore and revoked access.

## Verification

Run the Rust workspace tests and `node tests/gallery-links-desktop.mjs` after building Windows Core and the UI. The fixture uses red PNG, blue JPEG and green WebP samples. It checks mixed import, pagination, source revisions, keyboard and pointer connections, deletion and Undo, and restart. Then run `node tests/palette-desktop.mjs` for known swatches and shares, empty and transparent input, stale results, cancellation, provenance, history and restart.

Run `node tests/palette-png-windows.mjs` for PNG color chunk precedence, legacy gamma and chromaticities, limited-range SDR, 16-bit color and alpha, and explicit HDR rejection with previous history retained.

Run `node tests/metadata-desktop.mjs` for a single File and a paged Gallery, hero rendering, automatic Directory refresh, narrow file selection, synthetic GPS and camera fields, a malformed EXIF block, revocation after replacement, persisted coordinate exclusion and restart. Run `node tests/metadata-formats-windows.mjs` for mixed formats from Directory, origin labels, checksums and unchanged originals.

Run `node tests/comparison-desktop.mjs` for individual and Gallery media, format restrictions, pairing, the four layouts, source updates and synchronized video.

Run `node tests/directory-source-desktop.mjs` for nested Directory sources, Metadata, external edits, protected storage, link exclusion and preservation of results after reopening.
