# Public privacy reports v1

Metadata Inspection, Metadata Cleaner in Safe or Uncompromising, Content Redaction and Semantic De-identification produce managed public report worksheets. The Data ports retain the existing five columns. Source versions use ordinal labels. Coverage, decisions, and results use controlled labels and reason codes. The public worksheet name comes from the report type. The projection does not copy node labels, original filenames, private evidence, internal policy identifiers, or analysis paths.

Core validates the resulting report fields as a second check on projection. The guard rejects common path and network-address forms, UUIDs, digests, platform identifiers and application markers. A refusal returns a fixed reason without including the field. Metadata Inspection uses the same guard for its typed JSON summary. Raw Inspector evidence and private workflow history remain in the project and are outside these report exports.

Managed sheets are marked `publicReport` in the workbook view. Core generates the mark on the live projection and does not read it from stored or imported workbooks. A linked Dataset propagates the mark and the already projected rows. The default export name for a workbook containing a managed sheet is `report.xlsx`. CSV and TSV use the selected sheet. XLSX retains the worksheets the user included, removes document properties, and rebuilds the generated package from approved parts with neutral ZIP attributes and internal-only relationships.

The guard applies to managed public report fields. User-authored worksheets and the contents intentionally retained in pixels, audio, or scene geometry follow their own policies. The legacy Balance and Full Dataset views remain available in compatibility mode. After migration, a legacy result is omitted from the new report until Cleaner runs with the new settings.

Verified file publication uses the independent format validators and binds publication read-back to the verified bytes. Public report checks do not establish that a retained visual or audible identifier was redacted. Manage those identifiers with a content review and the corresponding redaction or disclosure policy.
