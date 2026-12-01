use std::io::Cursor;

use calamine::{Data, DataRef, Reader, SheetType, Xlsx};
use serde::Serialize;

use super::{scan_records, xlsx::check_archive};
use crate::{Error, Result};

pub(crate) const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const PAGE_ROWS: usize = 64;
const PAGE_COLUMNS: usize = 8;
// A page must fit through Core even in the worst case for JSON escaping.
const MAX_PAGE_BYTES: usize = 6 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablePage {
    sheets: Vec<String>,
    row_count: usize,
    column_count: usize,
    page_rows: usize,
    page_columns: usize,
    rows: Vec<Vec<String>>,
}

struct Window {
    row: usize,
    column: usize,
    row_count: usize,
    column_count: usize,
    bytes: usize,
    cells: Vec<Vec<String>>,
}

impl Window {
    fn new(row: usize, column: usize) -> Self {
        Self {
            row,
            column,
            row_count: 0,
            column_count: 0,
            bytes: 0,
            cells: vec![vec![String::new(); PAGE_COLUMNS]; PAGE_ROWS],
        }
    }

    fn set(&mut self, row: usize, column: usize, value: String) {
        self.bytes = self.bytes.saturating_add(value.len());
        if self.bytes <= MAX_PAGE_BYTES {
            self.cells[row][column] = value;
        }
    }

    fn finish(mut self, sheets: Vec<String>) -> Result<TablePage> {
        if self.bytes > MAX_PAGE_BYTES {
            return Err(Error::Invalid(
                "This part of the sheet exceeds the viewer’s data limit",
            ));
        }
        self.cells
            .truncate(self.row_count.saturating_sub(self.row).min(PAGE_ROWS));
        for row in &mut self.cells {
            row.truncate(
                self.column_count
                    .saturating_sub(self.column)
                    .min(PAGE_COLUMNS),
            );
        }
        Ok(TablePage {
            sheets,
            row_count: self.row_count,
            column_count: self.column_count,
            page_rows: PAGE_ROWS,
            page_columns: PAGE_COLUMNS,
            rows: self.cells,
        })
    }
}

pub(crate) fn workbook(bytes: &[u8], sheet: usize, row: usize, column: usize) -> Result<TablePage> {
    let invalid = |_| Error::Invalid("Could not read this Excel workbook");
    check_archive(bytes, false)?;
    let mut workbook = Xlsx::new(Cursor::new(bytes)).map_err(invalid)?;
    let sheets: Vec<String> = workbook
        .sheets_metadata()
        .iter()
        .filter(|item| item.typ == SheetType::WorkSheet)
        .map(|item| item.name.clone())
        .collect();
    let name = sheets
        .get(sheet)
        .ok_or(Error::Invalid("Choose a worksheet in this workbook"))?;
    let mut input = workbook.worksheet_cells_reader(name).map_err(invalid)?;
    let mut window = Window::new(row, column);
    while let Some(cell) = input.next_cell_with_formula().map_err(invalid)? {
        if matches!(cell.value, DataRef::Empty) && cell.formula.is_none() {
            continue;
        }
        let (r, c) = cell.pos;
        let (r, c) = (r as usize, c as usize);
        window.row_count = window.row_count.max(r + 1);
        window.column_count = window.column_count.max(c + 1);
        if let (Some(y), Some(x)) = (r.checked_sub(row), c.checked_sub(column))
            && y < PAGE_ROWS
            && x < PAGE_COLUMNS
        {
            window.set(
                y,
                x,
                match cell.value {
                    DataRef::SharedString(text) => text.to_owned(),
                    DataRef::Empty => cell
                        .formula
                        .map_or_else(String::new, |text| format!("={text}")),
                    value => Data::from(value).to_string(),
                },
            );
        }
    }
    window.finish(sheets)
}

pub(crate) fn delimited(
    text: &str,
    separator: char,
    row: usize,
    column: usize,
) -> Result<TablePage> {
    let mut window = Window::new(row, column);
    scan_records(text, separator, false, |record| {
        let index = window.row_count;
        window.row_count += 1;
        window.column_count = window.column_count.max(record.cells.len());
        if let Some(y) = index.checked_sub(row)
            && y < PAGE_ROWS
        {
            for (x, value) in record
                .cells
                .into_iter()
                .skip(column)
                .take(PAGE_COLUMNS)
                .enumerate()
            {
                window.set(y, x, value);
            }
        }
        Ok(true)
    })
    .map_err(|issue| issue.error())?;
    window.finish(vec![])
}
