use std::cmp::Reverse;

use super::{Column, ColumnKind, Dataset, Row, Workbook, workbook};
use crate::{Error, Result, checklist::Checklist, palette::Swatch};
use uuid::Uuid;

impl Workbook {
    pub(crate) fn append_link_inspection(&mut self, records: Vec<[String; 5]>) {
        let rows = records
            .into_iter()
            .enumerate()
            .map(|(index, cells)| Row {
                id: Uuid::from_u128(index as u128 + 1),
                cells: cells.into(),
            })
            .collect();
        self.append_rows(
            "Link Inspection",
            [
                ("Link #", ColumnKind::Number),
                ("Host", ColumnKind::String),
                ("Level", ColumnKind::String),
                ("Findings", ColumnKind::String),
                ("Coverage · UTC ms", ColumnKind::String),
            ],
            rows,
        );
    }

    pub(crate) fn append_metadata(
        &mut self,
        name: &str,
        records: Vec<[String; 5]>,
        public_report: bool,
    ) {
        let rows = records
            .into_iter()
            .enumerate()
            .map(|(index, cells)| Row {
                id: Uuid::from_u128(index as u128 + 1),
                cells: cells.into(),
            })
            .collect();
        let sheet = self.append_rows(
            name,
            [
                ("File #", ColumnKind::Number),
                ("Group", ColumnKind::String),
                ("Field", ColumnKind::String),
                ("Value", ColumnKind::String),
                ("Origin", ColumnKind::String),
            ],
            rows,
        );
        sheet.public_report = public_report;
    }

    pub(crate) fn append_palette(&mut self, name: &str, colors: &[Swatch]) -> Result<()> {
        let mut colors: Vec<_> = colors.iter().collect();
        colors.sort_by_key(|swatch| Reverse(swatch.basis_points));
        let rows = colors
            .into_iter()
            .map(|swatch| {
                let rgb = swatch
                    .hex
                    .strip_prefix('#')
                    .filter(|hex| hex.len() == 6)
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                    .ok_or(Error::Invalid("Invalid Palette color"))?;
                let [_, r, g, b] = rgb.to_be_bytes();
                let peak = u32::from(r.max(g).max(b));
                let ink = |channel| {
                    if peak == 0 {
                        0
                    } else {
                        ((peak - u32::from(channel)) * 100 + peak / 2) / peak
                    }
                };
                let k = ((255 - peak) * 100 + 127) / 255;
                Ok(Row {
                    id: Uuid::from_u128(u128::from(rgb) + 1),
                    cells: vec![
                        swatch.hex.clone(),
                        format!("{r}, {g}, {b}"),
                        format!("{}%, {}%, {}%, {k}%", ink(r), ink(g), ink(b)),
                        format!(
                            "{}.{:02}",
                            swatch.basis_points / 100,
                            swatch.basis_points % 100
                        ),
                    ],
                })
            })
            .collect::<Result<Vec<_>>>()?;
        self.append_rows(
            name,
            [
                ("HEX", ColumnKind::String),
                ("RGB", ColumnKind::String),
                ("CMYK", ColumnKind::String),
                ("Share (%)", ColumnKind::Number),
            ],
            rows,
        );
        Ok(())
    }

    pub(crate) fn append_calendar(&mut self, name: &str, mut entries: Vec<crate::calendar::Entry>) {
        entries.sort_by(|a, b| (&a.date, &a.label, a.id).cmp(&(&b.date, &b.label, b.id)));
        let has_schedule = entries.iter().any(|entry| entry.schedule_time.is_some());
        let rows = entries
            .into_iter()
            .map(|entry| Row {
                id: entry.id,
                cells: vec![
                    entry.date,
                    entry.label,
                    if entry.task {
                        "Task"
                    } else if entry.schedule_time.is_some() {
                        "Schedule mark"
                    } else {
                        "Mark"
                    }
                    .into(),
                    entry.color,
                    match (entry.task || entry.schedule_time.is_some(), entry.done) {
                        (true, Some(true)) => "Done",
                        (true, _) => "Not done",
                        (false, _) => "",
                    }
                    .into(),
                    entry
                        .completion
                        .map_or_else(String::new, |stamp| stamp.occurred_at),
                ]
                .into_iter()
                .chain(has_schedule.then(|| entry.schedule_time.unwrap_or_default()))
                .collect(),
            })
            .collect();
        self.append_rows(
            name,
            [
                ("Date", ColumnKind::String),
                ("Title", ColumnKind::String),
                ("Type", ColumnKind::String),
                ("Color", ColumnKind::String),
                ("Status", ColumnKind::String),
                ("Completed at (UTC)", ColumnKind::String),
            ]
            .into_iter()
            .chain(has_schedule.then_some(("Local time", ColumnKind::String))),
            rows,
        );
    }

    pub(crate) fn append_checklist(&mut self, name: &str, checklist: Checklist) {
        let rows = checklist
            .items
            .into_iter()
            .map(|item| Row {
                id: item.id,
                cells: vec![
                    item.label,
                    if item.done { "Done" } else { "Not done" }.into(),
                    item.completion
                        .map_or_else(String::new, |stamp| stamp.occurred_at),
                ],
            })
            .collect();
        self.append_rows(
            name,
            [
                ("Task", ColumnKind::String),
                ("Status", ColumnKind::String),
                ("Completed at (UTC)", ColumnKind::String),
            ],
            rows,
        );
    }

    pub(super) fn append_rows(
        &mut self,
        name: &str,
        columns: impl IntoIterator<Item = (&'static str, ColumnKind)>,
        rows: Vec<Row>,
    ) -> &mut workbook::Worksheet {
        self.append_sheet(workbook::Worksheet::from_table(
            workbook::source_sheet_name(name),
            true,
            Dataset {
                columns: columns
                    .into_iter()
                    .map(|(name, kind)| Column {
                        name: name.into(),
                        kind,
                    })
                    .collect(),
                rows,
                workbook: None,
            },
        ));
        self.sheets.last_mut().expect("a worksheet was appended")
    }
}
