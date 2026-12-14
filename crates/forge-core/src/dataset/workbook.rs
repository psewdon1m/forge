use std::collections::{BTreeMap, HashSet};

use super::*;
use crate::AssetRef;

const MAX_SHEETS: usize = 16;
pub(super) const MAX_GRID_ROWS: usize = MAX_ROWS + 1;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Workbook {
    pub(crate) title: String,
    pub(crate) sheets: Vec<Worksheet>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Worksheet {
    pub(crate) name: String,
    pub(crate) header: bool,
    #[serde(skip_deserializing, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) public_report: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_link_id: Option<Uuid>,
    pub(super) columns: Vec<Column>,
    pub(super) rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) widths: BTreeMap<usize, u32>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) heights: BTreeMap<usize, u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) attachments: Vec<Attachment>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attachment {
    pub(super) row: usize,
    pub(super) column: usize,
    pub(super) asset: AssetRef,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CellAddress {
    pub node_id: Uuid,
    pub sheet: usize,
    pub row: usize,
    pub column: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CellEdit {
    row: usize,
    column: usize,
    value: String,
    #[serde(default)]
    clear_attachment: bool,
    #[serde(default)]
    attachment: Option<AssetRef>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WorkbookEdit {
    Rename {
        title: String,
    },
    Replace {
        workbook: Workbook,
    },
    ImportText {
        title: String,
        text: String,
        options: ImportOptions,
    },
    SetCells {
        sheet: usize,
        row: usize,
        column: usize,
        values: Vec<Vec<String>>,
        #[serde(default)]
        clear_attachments: bool,
        #[serde(default)]
        attachments: Vec<Attachment>,
    },
    Paste {
        sheet: usize,
        row: usize,
        column: usize,
        text: String,
    },
    PatchCells {
        sheet: usize,
        cells: Vec<CellEdit>,
    },
    Resize {
        sheet: usize,
        axis: Axis,
        index: usize,
        pixels: u32,
    },
    RemoveAttachment {
        sheet: usize,
        row: usize,
        column: usize,
        version_id: Uuid,
    },
    AddSheet,
    RemoveSheet {
        sheet: usize,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Axis {
    Row,
    Column,
}

impl Worksheet {
    pub(super) fn from_table(name: String, header: bool, data: Dataset) -> Self {
        Self {
            name,
            header,
            public_report: false,
            source_link_id: None,
            columns: data.columns,
            rows: data.rows,
            widths: BTreeMap::new(),
            heights: BTreeMap::new(),
            attachments: Vec::new(),
        }
    }

    pub(super) fn legacy(&self) -> Dataset {
        Dataset {
            columns: self.columns.clone(),
            rows: self.rows.clone(),
            workbook: None,
        }
    }

    fn height(&self) -> usize {
        self.rows.len() + usize::from(self.header)
    }

    fn check_address(&self, row: usize, column: usize) -> Result<()> {
        if row >= MAX_GRID_ROWS || column >= MAX_COLUMNS {
            return Err(Error::Invalid("The cell exceeds Dataset limits"));
        }
        Ok(())
    }

    fn replace_attachment(&mut self, row: usize, column: usize, asset: AssetRef) -> Result<()> {
        self.check_address(row, column)?;
        self.ensure_cell(row, column);
        self.attachments
            .retain(|item| item.row != row || item.column != column);
        self.attachments.push(Attachment { row, column, asset });
        Ok(())
    }

    fn ensure_cell(&mut self, row: usize, column: usize) {
        if column >= self.columns.len() {
            self.columns
                .extend((self.columns.len()..=column).map(|index| Column {
                    name: if self.header {
                        String::new()
                    } else {
                        format!("Column {}", index + 1)
                    },
                    kind: ColumnKind::String,
                }));
            for record in &mut self.rows {
                record.cells.resize(self.columns.len(), String::new());
            }
        }
        let data_rows = row + 1 - usize::from(self.header);
        self.rows
            .resize_with(data_rows.max(self.rows.len()), || Row {
                id: Uuid::new_v4(),
                cells: vec![String::new(); self.columns.len()],
            });
    }

    fn set_cells(
        &mut self,
        row: usize,
        column: usize,
        values: Vec<Vec<String>>,
        clear_attachments: bool,
    ) -> Result<()> {
        for (y, cells) in values.into_iter().enumerate() {
            for (x, raw) in cells.into_iter().enumerate() {
                let row = row.checked_add(y).ok_or(Error::Limit)?;
                let column = column.checked_add(x).ok_or(Error::Limit)?;
                self.set_cell(row, column, raw, clear_attachments)?;
            }
        }
        Ok(())
    }

    fn set_cell(
        &mut self,
        row: usize,
        column: usize,
        raw: String,
        clear_attachment: bool,
    ) -> Result<()> {
        self.check_address(row, column)?;
        if raw.is_empty() && (row >= self.height() || column >= self.columns.len()) {
            return Ok(());
        }
        if clear_attachment {
            self.attachments
                .retain(|item| item.row != row || item.column != column);
        }
        self.ensure_cell(row, column);
        if self.header && row == 0 {
            if !valid_cell(&raw) {
                return Err(Error::Invalid("Invalid Dataset column label"));
            }
            self.columns[column].name = raw;
        } else {
            let kind = self.columns[column].kind;
            if !valid(kind, &raw) {
                return Err(Error::Dataset {
                    line: row + 1,
                    column: Some(column + 1),
                    message: expected(kind),
                });
            }
            self.rows[row - usize::from(self.header)].cells[column] = raw;
        }
        Ok(())
    }

    pub(super) fn fields(&self, row: usize) -> impl Iterator<Item = (String, ColumnKind)> + '_ {
        self.columns.iter().enumerate().map(move |(index, column)| {
            let (text, kind) = if self.header && row == 0 {
                (column.name.as_str(), ColumnKind::String)
            } else {
                (
                    self.rows[row - usize::from(self.header)].cells[index].as_str(),
                    column.kind,
                )
            };
            let mut files = self
                .attachments
                .iter()
                .filter(|item| item.row == row && item.column == index)
                .peekable();
            if files.peek().is_none() {
                return (text.to_owned(), kind);
            }
            let mut value = text.to_owned();
            for file in files {
                if !value.is_empty() {
                    value.push('\n');
                }
                value.push_str(&file.asset.name);
            }
            (value, ColumnKind::String)
        })
    }
}

impl Workbook {
    pub(crate) fn append_source(content: &mut Content, mut source: Self) -> Result<()> {
        let mut workbook = Self::from_content(content)?;
        if workbook.is_untouched() {
            return source.store(content);
        }
        if workbook.sheets.len() + source.sheets.len() > MAX_SHEETS {
            return Err(Error::Invalid("A Dataset can contain up to 16 worksheets"));
        }
        if let Some(link) = source.sheets.first().and_then(|sheet| sheet.source_link_id) {
            for sheet in &mut workbook.sheets {
                if sheet.source_link_id == Some(link) {
                    sheet.source_link_id = None;
                }
            }
        }
        for sheet in source.sheets.drain(..) {
            workbook.append_sheet(sheet);
        }
        workbook.store(content)
    }

    fn is_untouched(&self) -> bool {
        self.title == "Untitled" && self.sheets.len() == 1 && {
            let sheet = &self.sheets[0];
            sheet.name == "Sheet 1"
                && sheet.source_link_id.is_none()
                && sheet.columns.is_empty()
                && sheet.rows.is_empty()
                && sheet.widths.is_empty()
                && sheet.heights.is_empty()
                && sheet.attachments.is_empty()
        }
    }

    pub(crate) fn mark_file_source(&mut self, link: Uuid) {
        for sheet in &mut self.sheets {
            sheet.source_link_id = Some(link);
        }
    }

    pub(crate) fn append_pool_sheets(&mut self, source: Self) -> Result<()> {
        if self.sheets.len() + source.sheets.len() > MAX_SHEETS {
            return Err(Error::Invalid("A Dataset can contain up to 16 worksheets"));
        }
        for mut sheet in source.sheets {
            sheet.source_link_id = None;
            self.append_sheet(sheet);
        }
        Ok(())
    }

    pub(crate) fn file_sheet_indices(&self, link: Uuid) -> impl Iterator<Item = usize> + '_ {
        self.sheets
            .iter()
            .enumerate()
            .filter_map(move |(index, sheet)| (sheet.source_link_id == Some(link)).then_some(index))
    }

    pub(crate) fn legacy_file_sheet_indices(&self, before: &Self, after: &Self) -> Vec<usize> {
        let start = if before.is_untouched() {
            0
        } else {
            before.sheets.len()
        };
        let imported = after.sheets.get(start..).unwrap_or_default();
        self.sheets
            .iter()
            .enumerate()
            .filter_map(|(index, current)| {
                (current.source_link_id.is_none()
                    && imported.iter().any(|original| {
                        original.source_link_id.is_none()
                            && current.name == original.name
                            && current.header == original.header
                            && original.rows.first().is_none_or(|first| {
                                current.rows.first().is_some_and(|row| row.id == first.id)
                            })
                    }))
                .then_some(index)
            })
            .collect()
    }

    pub(super) fn append_sheet(&mut self, mut sheet: Worksheet) {
        let name = sheet.name.clone();
        let mut index = 2;
        while self
            .sheets
            .iter()
            .any(|existing| existing.name.to_lowercase() == sheet.name.to_lowercase())
        {
            let suffix = format!(" ({index})");
            let prefix: String = name.chars().take(31 - suffix.len()).collect();
            sheet.name = format!("{prefix}{suffix}");
            index += 1;
        }
        self.sheets.push(sheet);
    }

    pub(crate) fn from_content(content: &Content) -> Result<Self> {
        let mut data = Dataset::decode(Dataset::payload(content)?)?;
        Ok(data.workbook.take().unwrap_or_else(|| Workbook {
            title: "Untitled".into(),
            sheets: vec![Worksheet::from_table(
                "Sheet 1".into(),
                !data.columns.is_empty(),
                data,
            )],
        }))
    }

    pub(super) fn validate(&self) -> Result<()> {
        if self.title.trim().is_empty()
            || self.title.chars().count() > 240
            || self.title.chars().any(char::is_control)
            || self.sheets.len() > MAX_SHEETS
        {
            return Err(Error::Invalid("Invalid Dataset title or worksheet count"));
        }
        let mut names = HashSet::new();
        for sheet in &self.sheets {
            if !valid_sheet_name(&sheet.name) || !names.insert(sheet.name.to_lowercase()) {
                return Err(Error::Invalid(
                    "Invalid or duplicate Dataset worksheet name",
                ));
            }
            Dataset::validate_table(
                &sheet.columns,
                &sheet.rows,
                MAX_GRID_ROWS - usize::from(sheet.header),
            )?;
            if sheet
                .widths
                .iter()
                .any(|(&index, &size)| index >= MAX_COLUMNS || size == 0)
                || sheet
                    .heights
                    .iter()
                    .any(|(&index, &size)| index >= MAX_GRID_ROWS || size == 0)
            {
                return Err(Error::Invalid("Invalid Dataset row or column size"));
            }
            let mut attachments = HashSet::new();
            for item in &sheet.attachments {
                if item.row >= sheet.height()
                    || item.column >= sheet.columns.len()
                    || !attachments.insert((item.row, item.column, item.asset.version_id))
                {
                    return Err(Error::Invalid("Invalid or duplicate Dataset attachment"));
                }
                item.asset.validate()?;
            }
        }
        Ok(())
    }

    fn store(self, content: &mut Content) -> Result<()> {
        self.validate()?;
        Dataset {
            columns: vec![],
            rows: vec![],
            workbook: Some(self),
        }
        .store(content)
    }

    pub(crate) fn edit(content: &mut Content, edit: WorkbookEdit) -> Result<()> {
        let mut workbook = Self::from_content(content)?;
        workbook.apply_edit(edit)?;
        workbook.store(content)
    }

    pub(crate) fn apply_edit(&mut self, edit: WorkbookEdit) -> Result<()> {
        let workbook = self;
        match edit {
            WorkbookEdit::Rename { title } => workbook.title = title.trim().to_owned(),
            WorkbookEdit::Replace {
                workbook: replacement,
            } => *workbook = replacement,
            WorkbookEdit::ImportText {
                title,
                text,
                options,
            } => {
                workbook.title = title;
                workbook.sheets = vec![Worksheet::from_table(
                    "Sheet 1".into(),
                    options.header,
                    parse(&text, &options).build()?,
                )];
            }
            WorkbookEdit::SetCells {
                sheet,
                row,
                column,
                values,
                clear_attachments,
                attachments,
            } => {
                let mut occupied = HashSet::new();
                let table = workbook.sheet_mut(sheet)?;
                for item in attachments {
                    if !occupied.insert((item.row, item.column))
                        || values
                            .get(item.row)
                            .and_then(|cells| cells.get(item.column))
                            .is_none()
                    {
                        return Err(Error::Invalid("Invalid Dataset clipboard attachment"));
                    }
                    table.replace_attachment(
                        row.checked_add(item.row).ok_or(Error::Limit)?,
                        column.checked_add(item.column).ok_or(Error::Limit)?,
                        item.asset,
                    )?;
                }
                table.set_cells(row, column, values, clear_attachments)?;
            }
            WorkbookEdit::Paste {
                sheet,
                row,
                column,
                text,
            } => {
                check_input(&text).map_err(|issue| issue.error())?;
                let values = if text.contains(['\t', '\n', '\r']) {
                    records(&text, Delimiter::Tab)
                        .map_err(|issue| issue.error())?
                        .into_iter()
                        .map(|row| row.cells)
                        .collect()
                } else {
                    vec![vec![text]]
                };
                workbook
                    .sheet_mut(sheet)?
                    .set_cells(row, column, values, false)?;
            }
            WorkbookEdit::PatchCells { sheet, cells } => {
                let table = workbook.sheet_mut(sheet)?;
                let mut occupied = HashSet::new();
                for cell in cells {
                    if !occupied.insert((cell.row, cell.column)) {
                        return Err(Error::Invalid("Duplicate Dataset cell edit"));
                    }
                    table.set_cell(cell.row, cell.column, cell.value, cell.clear_attachment)?;
                    if let Some(asset) = cell.attachment {
                        table.replace_attachment(cell.row, cell.column, asset)?;
                    }
                }
            }
            WorkbookEdit::Resize {
                sheet,
                axis,
                index,
                pixels,
            } => {
                let sheet = workbook.sheet_mut(sheet)?;
                match axis {
                    Axis::Row => {
                        sheet.heights.insert(index, pixels);
                    }
                    Axis::Column => {
                        sheet.widths.insert(index, pixels);
                    }
                }
            }
            WorkbookEdit::RemoveAttachment {
                sheet,
                row,
                column,
                version_id,
            } => {
                workbook.sheet_mut(sheet)?.attachments.retain(|item| {
                    item.row != row || item.column != column || item.asset.version_id != version_id
                });
            }
            WorkbookEdit::AddSheet => {
                let name = (1..=MAX_SHEETS + 1)
                    .map(|index| format!("Sheet {index}"))
                    .find(|name| {
                        workbook
                            .sheets
                            .iter()
                            .all(|sheet| !sheet.name.eq_ignore_ascii_case(name))
                    })
                    .ok_or(Error::Limit)?;
                workbook.sheets.push(Worksheet::from_table(
                    name,
                    false,
                    Dataset {
                        columns: vec![],
                        rows: vec![],
                        workbook: None,
                    },
                ));
            }
            WorkbookEdit::RemoveSheet { sheet } => {
                workbook.sheet_mut(sheet)?;
                workbook.sheets.remove(sheet);
            }
        }
        workbook.validate()
    }

    fn sheet_mut(&mut self, sheet: usize) -> Result<&mut Worksheet> {
        self.sheets
            .get_mut(sheet)
            .ok_or(Error::Invalid("That Dataset worksheet is missing"))
    }

    pub(crate) fn check_attachment_target(content: &Content, cell: &CellAddress) -> Result<()> {
        Self::from_content(content)?
            .sheet_mut(cell.sheet)?
            .check_address(cell.row, cell.column)
    }

    pub(crate) fn attach(content: &mut Content, cell: &CellAddress, asset: AssetRef) -> Result<()> {
        let mut workbook = Self::from_content(content)?;
        let sheet = workbook.sheet_mut(cell.sheet)?;
        sheet.replace_attachment(cell.row, cell.column, asset)?;
        workbook.store(content)
    }

    pub(crate) fn assets(&self) -> impl Iterator<Item = &AssetRef> {
        self.sheets
            .iter()
            .flat_map(|sheet| sheet.attachments.iter().map(|item| &item.asset))
    }

    pub(crate) fn attachment(&self, cell: &CellAddress, version_id: Uuid) -> Result<AssetRef> {
        self.sheets
            .get(cell.sheet)
            .and_then(|sheet| {
                sheet.attachments.iter().find(|item| {
                    item.row == cell.row
                        && item.column == cell.column
                        && item.asset.version_id == version_id
                })
            })
            .map(|item| item.asset.clone())
            .ok_or(Error::AssetUnavailable)
    }

    pub(crate) fn first_page(&self, revision: String, query: &Query) -> Result<Page> {
        self.sheets
            .first()
            .map(Worksheet::legacy)
            .unwrap_or_default()
            .page(revision, query)
    }

    pub(crate) fn export_sheet(
        &self,
        index: usize,
        delimiter: Delimiter,
        out: &mut impl Write,
    ) -> Result<()> {
        if self
            .sheets
            .get(index)
            .is_some_and(|sheet| sheet.height() == 0)
        {
            return Err(Error::Invalid("Add data before exporting a worksheet"));
        }
        self.write_sheet(index, delimiter, out)
    }

    pub(crate) fn write_sheet(
        &self,
        index: usize,
        delimiter: Delimiter,
        out: &mut impl Write,
    ) -> Result<()> {
        let sheet = self
            .sheets
            .get(index)
            .ok_or(Error::Invalid("That Dataset worksheet is missing"))?;
        for row in 0..sheet.height() {
            let fields: Vec<_> = sheet.fields(row).collect();
            write_row(
                out,
                delimiter,
                fields
                    .iter()
                    .map(|(text, kind)| (text.as_str(), matches!(kind, ColumnKind::String))),
            )?;
        }
        Ok(())
    }
}

pub(super) fn valid_sheet_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 31
        && !name.contains(['[', ']', ':', '*', '?', '/', '\\'])
        && !name.starts_with('\'')
        && !name.ends_with('\'')
        && !name.chars().any(char::is_control)
}

pub(super) fn source_sheet_name(name: &str) -> String {
    let name: String = name
        .trim()
        .chars()
        .take(31)
        .map(|ch| {
            if ch.is_control() || "[]:*?/\\'".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    if name.is_empty() {
        "Table".into()
    } else {
        name
    }
}
