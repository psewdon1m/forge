use std::{collections::HashSet, io::Cursor};

use calamine::{Data, DataRef, Reader, ReaderRef, Xlsx};
use quick_xml::{Reader as XmlReader, Writer as XmlWriter, events::Event};

use super::{
    workbook::{MAX_GRID_ROWS, Worksheet},
    *,
};

pub(super) const MAX_XLSX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Serialize)]
pub struct WorkbookFile {
    name: String,
    workbook: Workbook,
}

fn invalid() -> Error {
    Error::Invalid("Could not read this Excel workbook")
}

pub fn read_xlsx(path: &Path) -> Result<WorkbookFile> {
    let name = source_name(path)?;
    let title = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Untitled");
    let workbook = decode_xlsx(open_source(path)?, title)?;
    Ok(WorkbookFile { name, workbook })
}

pub(super) fn decode_xlsx(source: impl Read, title: &str) -> Result<Workbook> {
    let mut bytes = Vec::new();
    source.take(MAX_XLSX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_XLSX_BYTES {
        return Err(Error::Limit);
    }
    check_archive(&bytes, true)?;
    let mut input = Xlsx::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    let names = input.sheet_names();
    if !(1..=16).contains(&names.len()) {
        return Err(Error::Invalid(
            "Choose an Excel workbook with up to 16 sheets",
        ));
    }
    let mut sheets = Vec::with_capacity(names.len());
    let mut stored_bytes = 0;
    for label in names {
        let range = input.worksheet_range_ref(&label).map_err(|_| invalid())?;
        let mut data = Dataset {
            columns: vec![],
            rows: vec![],
            workbook: None,
        };
        if let (Some((last_row, last_column)), false) = (range.end(), range.is_empty()) {
            if last_row as usize >= MAX_GRID_ROWS || last_column as usize >= MAX_COLUMNS {
                return Err(Error::Invalid(
                    "Excel sheets can have up to 2,001 rows and 256 columns in Forge",
                ));
            }
            for column in 0..=last_column {
                let mut kinds =
                    (0..=last_row).filter_map(|row| match range.get_value((row, column)) {
                        None | Some(DataRef::Empty) => None,
                        Some(DataRef::Int(_) | DataRef::Float(_)) => Some(1),
                        Some(DataRef::Bool(_)) => Some(2),
                        _ => Some(0),
                    });
                let kind = match kinds.next() {
                    Some(1) if kinds.all(|kind| kind == 1) => ColumnKind::Number,
                    Some(2) if kinds.all(|kind| kind == 2) => ColumnKind::Boolean,
                    _ => ColumnKind::String,
                };
                data.columns.push(Column {
                    name: format!("Column {}", column + 1),
                    kind,
                });
            }
            for row in 0..=last_row {
                let mut cells = Vec::with_capacity(last_column as usize + 1);
                for column in 0..=last_column {
                    let raw = match range.get_value((row, column)) {
                        Some(DataRef::SharedString(text)) if text.len() > MAX_CELL => {
                            return Err(Error::Limit);
                        }
                        Some(DataRef::SharedString(text)) => (*text).to_owned(),
                        Some(value) => Data::from(value.clone()).to_string(),
                        None => String::new(),
                    };
                    stored_bytes += raw.len() + 2;
                    if stored_bytes > MAX_PAYLOAD || !valid_cell(&raw) {
                        return Err(Error::Limit);
                    }
                    cells.push(raw);
                }
                data.rows.push(Row {
                    id: Uuid::new_v4(),
                    cells,
                });
            }
        }
        sheets.push(Worksheet::from_table(label, false, data));
    }
    let workbook = Workbook {
        title: title.to_owned(),
        sheets,
    };
    workbook.validate()?;
    if serde_json::to_vec(&workbook)?.len() > MAX_PAYLOAD - 64 {
        return Err(Error::Limit);
    }
    Ok(workbook)
}

pub(super) fn source_tables(bytes: &[u8]) -> Result<Vec<SourceTable>> {
    if bytes.len() as u64 > MAX_XLSX_BYTES {
        return Err(Error::Limit);
    }
    let has_computed_ranges = check_parts(bytes, true)?;
    let mut input = Xlsx::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    let names = input.sheet_names();
    if !(1..=16).contains(&names.len()) {
        return Err(Error::Limit);
    }
    let mut tables = Vec::with_capacity(names.len());
    let mut stored_bytes = 0;
    for (index, name) in names.iter().enumerate() {
        let formulas = input.worksheet_formula(name).map_err(|_| invalid())?;
        let values = input.worksheet_range_ref(name).map_err(|_| invalid())?;
        let mut rows = Vec::new();
        if let Some((last_row, last_column)) = values
            .end()
            .into_iter()
            .chain(formulas.end())
            .reduce(|(row, col), (next_row, next_col)| (row.max(next_row), col.max(next_col)))
        {
            if last_row as usize >= MAX_GRID_ROWS || last_column as usize >= MAX_COLUMNS {
                return Err(Error::Limit);
            }
            for row in 0..=last_row {
                let mut cells = Vec::with_capacity(last_column as usize + 1);
                for column in 0..=last_column {
                    let value = values
                        .get_value((row, column))
                        .map(|value| Data::from(value.clone()).to_string())
                        .unwrap_or_default();
                    stored_bytes += value.len() + 2;
                    if stored_bytes > MAX_PAYLOAD || !valid_cell(&value) {
                        return Err(Error::Limit);
                    }
                    let formula = formulas
                        .get_value((row, column))
                        .is_some_and(|value| !value.is_empty());
                    cells.push(SourceCell { value, formula });
                }
                rows.push(SourceRow {
                    number: row as usize + 1,
                    cells,
                });
            }
        }
        tables.push(SourceTable {
            sheet: Some(index + 1),
            rows,
            has_computed_ranges,
        });
    }
    Ok(tables)
}

pub(super) fn check_archive(bytes: &[u8], editing: bool) -> Result<()> {
    check_parts(bytes, editing).map(|_| ())
}

fn check_parts(bytes: &[u8], editing: bool) -> Result<bool> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
    let (max_parts, max_expansion) = if editing {
        (512, MAX_EXPANDED_BYTES)
    } else {
        (4_096, 128 * 1024 * 1024)
    };
    if zip.len() > max_parts {
        return Err(Error::Limit);
    }
    let mut expanded: u64 = 0;
    let mut has_computed_ranges = false;
    for index in 0..zip.len() {
        let part = zip.by_index(index).map_err(|_| invalid())?;
        expanded = expanded.checked_add(part.size()).ok_or(Error::Limit)?;
        if expanded > max_expansion || part.enclosed_name().is_none() || part.is_symlink() {
            return Err(Error::Limit);
        }
        if !part.name().map_err(|_| invalid())?.ends_with(".xml") {
            continue;
        }
        let mut xml = Vec::new();
        let limit = part.size();
        part.take(limit + 1).read_to_end(&mut xml)?;
        if xml.len() as u64 != limit {
            return Err(invalid());
        }
        has_computed_ranges |= check_xml(&xml, editing)?;
    }
    Ok(has_computed_ranges)
}

fn check_xml(xml: &[u8], editing: bool) -> Result<bool> {
    let mut reader = XmlReader::from_reader(xml);
    let mut in_sheet_data = false;
    let mut rows = 0;
    let mut columns = 0;
    let mut has_computed_ranges = false;
    loop {
        match reader.read_event().map_err(|_| invalid())? {
            Event::Start(node) | Event::Empty(node) => {
                let name = node.local_name();
                match name.as_ref() {
                    "sheetData" => in_sheet_data = true,
                    "row" if in_sheet_data && editing => {
                        rows += 1;
                        columns = 0;
                        if rows > MAX_GRID_ROWS {
                            return Err(Error::Limit);
                        }
                    }
                    "c" if in_sheet_data && editing => {
                        columns += 1;
                        if columns > MAX_COLUMNS {
                            return Err(Error::Limit);
                        }
                    }
                    "f" if in_sheet_data => {
                        if let Some(kind) = node.try_get_attribute("t").map_err(|_| invalid())? {
                            // Computed ranges can cache values in cells without their own formula.
                            has_computed_ranges |=
                                matches!(kind.value.as_ref(), "array" | "dataTable");
                        }
                        continue;
                    }
                    _ => continue,
                }
                if let Some(reference) = node.try_get_attribute("r").map_err(|_| invalid())?
                    && !bounded_reference(&reference.value)
                {
                    return Err(Error::Limit);
                }
            }
            Event::End(node) if node.local_name().as_ref() == "sheetData" => in_sheet_data = false,
            Event::DocType(_) => return Err(invalid()),
            Event::Eof => return Ok(has_computed_ranges),
            _ => {}
        }
    }
}

fn bounded_reference(value: &str) -> bool {
    let digits = value
        .find(|ch: char| !ch.is_ascii_uppercase())
        .unwrap_or(value.len());
    let column = value[..digits].bytes().try_fold(0usize, |column, byte| {
        column
            .checked_mul(26)?
            .checked_add(usize::from(byte - b'A' + 1))
    });
    column.is_some_and(|column| column <= MAX_COLUMNS)
        && value[digits..]
            .parse::<usize>()
            .is_ok_and(|row| (1..=MAX_GRID_ROWS).contains(&row))
}

impl Workbook {
    pub(crate) fn export_xlsx(&self, output: &mut impl Write) -> Result<()> {
        if self.sheets.is_empty() {
            return Err(Error::Invalid(
                "Add a worksheet before exporting the workbook",
            ));
        }
        let mut book = rust_xlsxwriter::Workbook::new();
        for sheet in &self.sheets {
            let output = book.add_worksheet();
            output.set_name(&sheet.name).map_err(|_| invalid())?;
            for row in 0..sheet.rows.len() + usize::from(sheet.header) {
                for (column, (text, kind)) in sheet.fields(row).enumerate() {
                    if text.is_empty() {
                        continue;
                    }
                    let row = row as u32;
                    let column = column as u16;
                    match kind {
                        ColumnKind::Number => output.write_number(
                            row,
                            column,
                            finite_number(&text).ok_or(Error::Corrupt("Invalid Dataset number"))?,
                        ),
                        ColumnKind::Boolean => {
                            output.write_boolean(row, column, text.eq_ignore_ascii_case("true"))
                        }
                        _ => output.write_string(row, column, text),
                    }
                    .map_err(|_| Error::Invalid("Could not encode the Excel worksheet"))?;
                }
            }
        }
        let bytes = book
            .save_to_buffer()
            .map_err(|_| Error::Invalid("Could not write the Excel workbook"))?;
        let public_report = self.sheets.iter().any(|sheet| sheet.public_report);
        write_xlsx_without_properties(&bytes, output, public_report)
    }
}

fn public_workbook_part(name: &str) -> bool {
    matches!(
        name,
        "[Content_Types].xml"
            | "_rels/.rels"
            | "xl/workbook.xml"
            | "xl/_rels/workbook.xml.rels"
            | "xl/styles.xml"
            | "xl/sharedStrings.xml"
            | "xl/theme/theme1.xml"
    ) || name
        .strip_prefix("xl/worksheets/sheet")
        .and_then(|name| name.strip_suffix(".xml"))
        .is_some_and(|index| !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit()))
}

fn write_xlsx_without_properties(
    bytes: &[u8],
    output: &mut impl Write,
    public_report: bool,
) -> Result<()> {
    let failed = || Error::Invalid("Could not assemble the Excel workbook");
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| failed())?;
    let mut writer = zip::ZipWriter::new_stream(output);
    let options =
        zip::write::SimpleFileOptions::default().last_modified_time(zip::DateTime::default());
    let mut public_parts = HashSet::new();
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).map_err(|_| failed())?;
        let name = file.name().map_err(|_| failed())?.into_owned();
        if name.starts_with("docProps/") {
            continue;
        }
        if public_report && (!public_workbook_part(&name) || !public_parts.insert(name.clone())) {
            return Err(failed());
        }
        let (element, attribute) = match name.as_str() {
            "[Content_Types].xml" => ("Override", "PartName"),
            "_rels/.rels" => ("Relationship", "Target"),
            "xl/_rels/workbook.xml.rels" if public_report => ("Relationship", "Target"),
            _ if public_report => {
                writer.start_file(name, options).map_err(|_| failed())?;
                std::io::copy(&mut file, &mut writer)?;
                continue;
            }
            _ => {
                writer.raw_copy_file(file).map_err(|_| failed())?;
                continue;
            }
        };
        let mut manifest = Vec::new();
        const MANIFEST_LIMIT: u64 = 1024 * 1024;
        file.take(MANIFEST_LIMIT + 1).read_to_end(&mut manifest)?;
        if manifest.len() as u64 > MANIFEST_LIMIT {
            return Err(Error::Limit);
        }
        let mut reader = XmlReader::from_reader(manifest.as_slice());
        let mut filtered = XmlWriter::new(Vec::new());
        loop {
            let event = reader.read_event().map_err(|_| failed())?;
            if matches!(event, Event::Eof) {
                break;
            }
            if public_report
                && matches!(&event, Event::Start(node) if node.local_name().as_ref() == element)
            {
                return Err(failed());
            }
            if let Event::Empty(node) = &event
                && node.local_name().as_ref() == element
            {
                let target = node.try_get_attribute(attribute).map_err(|_| failed())?;
                let relative = target
                    .as_ref()
                    .map(|target| target.value.strip_prefix('/').unwrap_or(&target.value));
                if relative.is_some_and(|target| target.starts_with("docProps/")) {
                    continue;
                }
                if public_report {
                    let target = relative.ok_or_else(failed)?;
                    let internal_target =
                        if name != "xl/_rels/workbook.xml.rels" || target.starts_with("xl/") {
                            public_workbook_part(target)
                        } else {
                            public_workbook_part(&format!("xl/{target}"))
                        };
                    if !internal_target
                        || node
                            .try_get_attribute("TargetMode")
                            .map_err(|_| failed())?
                            .is_some_and(|value| value.value.as_ref() != "Internal")
                    {
                        return Err(failed());
                    }
                }
            }
            filtered.write_event(event)?;
        }
        let filtered = filtered.into_inner();
        // A change in the writer's manifest syntax must fail before it can produce dangling links.
        if filtered
            .windows(b"docProps/".len())
            .any(|bytes| bytes == b"docProps/")
        {
            return Err(failed());
        }
        writer.start_file(name, options).map_err(|_| failed())?;
        writer.write_all(&filtered)?;
    }
    writer.finish().map_err(|_| failed())?;
    Ok(())
}

#[cfg(test)]
mod public_report_tests {
    use super::*;

    #[test]
    fn public_workbook_refuses_unmanaged_parts_and_external_links() {
        for (name, content) in [
            ("xl/externalLinks/externalLink1.xml", r#"<externalLink />"#),
            (
                "xl/_rels/workbook.xml.rels",
                r#"<Relationships><Relationship Target="https://proxy.test.invalid/report" TargetMode="External"/></Relationships>"#,
            ),
            (
                "_rels/.rels",
                r#"<Relationships><Relationship Target="xl/workbook.xml" TargetMode="External"/></Relationships>"#,
            ),
            (
                "[Content_Types].xml",
                r#"<Types><Override PartName="/xl/private.xml" ContentType="application/xml"/></Types>"#,
            ),
        ] {
            let mut source = zip::ZipWriter::new(Cursor::new(Vec::new()));
            source
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            source.write_all(content.as_bytes()).unwrap();
            let bytes = source.finish().unwrap().into_inner();
            assert!(
                write_xlsx_without_properties(&bytes, &mut Vec::new(), true).is_err(),
                "{name}"
            );
        }
    }
}
