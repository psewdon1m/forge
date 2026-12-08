# Metadata Inspection linkability

Forensic v6 compares JPEG and PNG files within the same current Metadata result. It uses verified byte snapshots and opens local files through Forge's existing source binding. Full-file duplicates continue to appear as exact duplicate findings.

- An EXIF link uses a decodable JPEG thumbnail with an exact declared extent. The finding compares the underlying thumbnail bytes. Image orientation, presentation, and the primary image can differ while the embedded JPEG is identical.
- An XMP link compares namespace-qualified Dublin Core identifiers and XMP Media Management document, original document, and instance identifiers. A document identifier may match an original document identifier in the other file. Matching values are case-sensitive after trimming and are omitted from the findings. They are assertions recorded in the source data. The comparison does not establish who created the files. XMP is interpreted locally with DTDs disabled. An identifier written as a URL is treated as text. Ambiguous, extended, and unsupported representations have explicit coverage states.

For each selected file, the peer scan reads at most 24 eligible peers, 8 MiB per file and 48 MiB in total. The reader checks a three-second deadline before starting each peer and during snapshot reads. The XMP parser accepts at most 256 KiB of decoded packet data and 4,096 XML nodes. Separate coverage checks distinguish thumbnail and identifier progress. A budget or unreadable peer can make the result incomplete even if some links were found.

The report records version IDs and verified hashes of read peers. Saving a report rechecks those snapshots. Reading a cached report rechecks peer freshness along with the selected source. A peer change discards the cached report and its public projection. The GUI exposes the findings through Privacy Risks, with a route back to private Forensic evidence.

Public reports and Data receive the aggregate Forensic count. They omit matched names, identifiers, peer versions and thumbnail hashes. The Windows release gate requires `inspectorLinkability`. The scenario covers JPEG/PNG equality, independent identifier equality, namespace and duplicate controls, same-size peer mutation with restored modification time, a 27-file budget fixture and the absence of URL requests.
