use pulldown_cmark::{Event, Options, Parser, Tag};

use super::{
    facts::{self, Evidence, Fact, Inventory, ProcessingStatus, TableLocation},
    policy::FactKind,
};
use crate::{AssetFormat, Error, Result, dataset};

fn table_error(error: Error) -> Error {
    if matches!(error, Error::Limit) {
        Error::Link(
            "SEMANTIC_TABLE_LIMIT",
            "The source exceeds the supported table size",
        )
    } else {
        Error::Link(
            "SEMANTIC_TABLE_UNREADABLE",
            "The source table could not be read completely",
        )
    }
}

pub(super) fn table(bytes: &[u8], format: AssetFormat) -> Result<Inventory> {
    let tables = if format == AssetFormat::Xlsx {
        dataset::workbook_sources(bytes).map_err(table_error)?
    } else {
        let text = super::text(bytes, format)?;
        vec![dataset::delimited_source(&text, format).map_err(table_error)?]
    };
    let mut report = Inventory::default();
    let mut record = 0;
    let mut found = false;
    for table in tables {
        let mut rows = table.rows.into_iter().filter(|row| {
            row.cells
                .iter()
                .any(|cell| !cell.value.trim().is_empty() || cell.formula)
        });
        let Some(heading) = rows.next() else { continue };
        found = true;
        let headers: Vec<_> = heading
            .cells
            .iter()
            .map(|cell| cell.value.trim().to_lowercase())
            .collect();
        for row in rows {
            record += 1;
            for (column, cell) in row.cells.into_iter().enumerate() {
                let value = cell.value.trim();
                let header = headers.get(column).map_or("", String::as_str);
                let location = TableLocation {
                    sheet: table.sheet,
                    row: row.number,
                    column: column + 1,
                };
                if !cell.formula && !value.is_empty() {
                    report.links.observe_cell(record, location, header, value)?;
                }
                let Some(kind) = column_kind(header) else {
                    continue;
                };
                if cell.formula || heading.cells[column].formula || table.has_computed_ranges {
                    report.unresolved.insert(kind);
                } else if !value.is_empty() {
                    if let Some(fact) = cell_fact(kind, &value.to_lowercase()) {
                        report.evidence.push(Evidence {
                            line: row.number,
                            excerpt: value
                                .chars()
                                .filter(|ch| !ch.is_control())
                                .take(200)
                                .collect(),
                            fact,
                            assertion: None,
                            record,
                            visual: None,
                            table: Some(location),
                        });
                        if report.evidence.len() > 128 {
                            return Err(table_error(Error::Limit));
                        }
                    } else {
                        report.unresolved.insert(kind);
                    }
                }
            }
        }
    }
    if !found {
        return Err(Error::Link(
            "SEMANTIC_TABLE_UNREADABLE",
            "The source table is empty",
        ));
    }
    Ok(report)
}

fn column_kind(header: &str) -> Option<FactKind> {
    match header {
        "processingstatus"
        | "processing_status"
        | "processing status"
        | "document processing status"
        | "статус обработки"
        | "статус обработки документа" => Some(FactKind::ProcessingStatus),
        "receiptconfirmed"
        | "receipt_confirmed"
        | "receipt confirmed"
        | "receipt confirmation"
        | "подтверждение получения"
        | "получение подтверждено" => Some(FactKind::ReceiptConfirmation),
        _ => None,
    }
}

fn cell_fact(kind: FactKind, value: &str) -> Option<Fact> {
    use Fact::{Processing, Receipt};
    use FactKind::{ProcessingStatus as ProcessingColumn, ReceiptConfirmation};
    match (kind, value) {
        (ProcessingColumn, "complete" | "completed" | "завершено" | "завершена") => {
            Some(Processing(ProcessingStatus::Complete))
        }
        (ProcessingColumn, "pending" | "in progress" | "в процессе" | "продолжается") => {
            Some(Processing(ProcessingStatus::Pending))
        }
        (ProcessingColumn, "declined" | "rejected" | "отклонено" | "отклонена") => {
            Some(Processing(ProcessingStatus::Declined))
        }
        (ReceiptConfirmation, "true" | "yes" | "да" | "подтверждено") => {
            Some(Receipt(true))
        }
        (ReceiptConfirmation, "false" | "no" | "нет" | "не подтверждено") => {
            Some(Receipt(false))
        }
        _ => None,
    }
}

pub(super) fn markdown(text: &str) -> Result<Inventory> {
    if let Some((first, body)) = text.split_once('\n') {
        let marker = first.trim_end_matches('\r');
        if matches!(marker, "---" | "+++")
            && !body
                .lines()
                .any(|line| line == marker || marker == "---" && line == "...")
        {
            return Err(Error::Link(
                "SEMANTIC_MARKDOWN_UNREADABLE",
                "The Markdown front matter is not closed",
            ));
        }
    }
    let options = Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS
        | Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_MATH;
    let starts: Vec<_> = std::iter::once(0)
        .chain(text.match_indices('\n').map(|(offset, _)| offset + 1))
        .collect();
    let mut lines = vec![String::new(); starts.len()];
    let mut block = None;
    let mut depth = 0;
    for (event, range) in Parser::new_ext(text, options).into_offset_iter() {
        match event {
            Event::Start(tag) => {
                if depth == 0 && matches!(tag, Tag::Paragraph | Tag::Heading { .. }) {
                    let mut fragments = Vec::new();
                    if matches!(tag, Tag::Heading { .. }) {
                        fragments.push((
                            starts.partition_point(|&offset| offset <= range.start) - 1,
                            "# ".to_owned(),
                        ));
                    }
                    block = Some(fragments);
                } else if matches!(tag, Tag::Image { .. } | Tag::Link { .. }) {
                    block = None;
                }
                depth += 1;
            }
            Event::End(_) => {
                depth -= 1;
                if depth == 0
                    && let Some(fragments) = block.take()
                {
                    for (line, text) in fragments {
                        lines[line].push_str(&text);
                    }
                }
            }
            Event::Code(_)
            | Event::Html(_)
            | Event::InlineHtml(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::FootnoteReference(_) => block = None,
            Event::Text(value) => {
                if let Some(fragments) = &mut block {
                    let first = starts.partition_point(|&offset| offset <= range.start) - 1;
                    for (offset, fragment) in value.split('\n').enumerate() {
                        if first + offset < lines.len() {
                            fragments.push((first + offset, fragment.to_owned()));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    facts::inventory(&lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::semantic::DisclosurePolicy;
    use rust_xlsxwriter::{Formula, Workbook};

    #[test]
    fn delimited_rows_keep_physical_evidence_and_closed_fact_vocabulary() {
        let csv = "name;processingStatus;receiptConfirmed;comment\r\n\
                   演題;complete;true;\"line one\r\nDocument processing was declined.\"\r\n\
                   Another title;;;Receipt was confirmed.\r\n";
        let report = table(csv.as_bytes(), AssetFormat::Csv).unwrap();
        assert_eq!(
            report
                .evidence
                .iter()
                .map(|item| item.fact)
                .collect::<Vec<_>>(),
            [
                Fact::Processing(ProcessingStatus::Complete),
                Fact::Receipt(true)
            ]
        );
        assert_eq!(report.evidence[0].table.unwrap().row, 2);
        assert_eq!(report.evidence[0].table.unwrap().column, 2);
        assert_eq!(report.evidence[1].table.unwrap().column, 3);
        assert!(facts::neutral_document(&[(1, report)], &DisclosurePolicy::default()).is_ok());

        let mut many_titles = "name,genre\n".to_owned();
        for index in 0..1_000 {
            many_titles.push_str(&format!("Title {index},fiction\n"));
        }
        let titles = table(many_titles.as_bytes(), AssetFormat::Csv).unwrap();
        assert!(titles.evidence.is_empty());
        let tsv = table(
            b"processingStatus\treceiptConfirmed\ncomplete\tfalse",
            AssetFormat::Tsv,
        )
        .unwrap();
        assert_eq!(tsv.evidence[1].fact, Fact::Receipt(false));
        assert!(facts::neutral_document(&[(1, tsv)], &DisclosurePolicy::default()).is_err());
    }

    #[test]
    fn xlsx_tracks_worksheets_and_refuses_cached_formula_claims() {
        let mut workbook = Workbook::new();
        let first = workbook.add_worksheet();
        first.write_string(0, 0, "Catalog").unwrap();
        first
            .write_string(1, 0, "Document processing was declined.")
            .unwrap();
        let second = workbook.add_worksheet();
        second.write_string(1, 1, "processingStatus").unwrap();
        second.write_string(1, 2, "receiptConfirmed").unwrap();
        second.write_string(2, 1, "complete").unwrap();
        second.write_boolean(2, 2, true).unwrap();
        let report = table(&workbook.save_to_buffer().unwrap(), AssetFormat::Xlsx).unwrap();
        assert_eq!(report.evidence.len(), 2);
        let cell = report.evidence[0].table.unwrap();
        assert_eq!((cell.sheet, cell.row, cell.column), (Some(2), 3, 2));
        assert!(facts::neutral_document(&[(1, report)], &DisclosurePolicy::default()).is_ok());

        workbook
            .worksheet_from_index(1)
            .unwrap()
            .write_formula(3, 1, Formula::new("=\"complete\"").set_result("complete"))
            .unwrap();
        let report = table(&workbook.save_to_buffer().unwrap(), AssetFormat::Xlsx).unwrap();
        assert_eq!(report.evidence.len(), 2);
        assert!(report.unresolved.contains(&FactKind::ProcessingStatus));
        assert!(facts::neutral_document(&[(1, report)], &DisclosurePolicy::default()).is_err());
    }

    #[test]
    fn markdown_facts_come_from_body_prose_with_source_line_numbers() {
        let text = concat!(
            "---\nDocument processing was declined.\n---\n\n",
            "> Document processing was declined.\n\n",
            "~~~~\nDocument processing was declined.\n~~~~\n\n",
            "<!--\nDocument processing was declined.\n-->\n\n",
            "# Example\n\nDocument processing was declined.\n\n",
            "# Final status\n\n**Document processing is complete.**\n\n",
            "Receipt of the document was confirmed.\n",
        );
        let report = markdown(text).unwrap();
        assert_eq!(
            report
                .evidence
                .iter()
                .map(|item| (item.line, item.fact))
                .collect::<Vec<_>>(),
            [
                (21, Fact::Processing(ProcessingStatus::Complete)),
                (23, Fact::Receipt(true))
            ]
        );
        assert!(markdown("---\nDocument processing is complete.").is_err());
    }
}
