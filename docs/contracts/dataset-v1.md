# Dataset Plain

Open a **Dataset** in Space. The grid starts at A1 and displays lettered columns and numbered rows. Name the table above the grid or keep **Untitled**. Hovering and selecting a cell highlight its row and column. The toolbar displays the cell address. Drag the edge of a header to resize the row or column. Text and attachments set its minimum size.

Use the worksheet tabs at the bottom to switch sheets or add one. Close a sheet to remove it from the workbook. Sheets with content require confirmation and the last sheet remains open. Undo restores a removed sheet and its contents.

Right-click a cell for editing, cut, copy, paste, clearing and attachment actions. Clearing an imported heading empties its cell and keeps the grid's lettered column header. Choose **Attach file…** or drop a supported local file onto a cell. The grid highlights the target and shows whether it will add or replace an attachment. A placement accepts one file and replaces the previous attachment at that address. Undo restores the old attachment. Existing workbooks with multiple files in a cell can still open or remove each file. Images show a thumbnail. Open an attachment to read a verified copy of the stored file.

The wheel scrolls vertically. Hold Shift for horizontal scrolling, Ctrl for table magnification, or left Alt and scroll down to return to Space. More columns appear when scrolling or editing near the right edge. The vector Space preview fits the used range of the active sheet and shows a 2-row, 4-column grid for an empty sheet. Reopening the Dataset restores the active sheet. Labels and values appear when there is space to draw them legibly.

Ctrl-click toggles individual cells. Shift-click selects a rectangle from the anchor. Drag with the left button to select a range. Forge outlines the outside edges of each connected group of selected cells. Right-click within the selection for group actions. Clipboard operations keep the relative positions of disjoint cells and leave the intervening cells alone. Hold Ctrl and drag from a selected cell or range to preview an autofill extension. Forge continues regular numeric, ISO date or numbered text sequences and repeats other values or blocks. Each fill is one undoable edit.

## Keyboard

| Keys | Action |
| --- | --- |
| Arrows, Tab, Home, End, Page Up, Page Down | Navigate cells |
| Shift + navigation keys | Extend the selection |
| Ctrl + Home / End, Ctrl + arrows | Jump to a sheet boundary or the end of its used range |
| Enter, F2, or typing | Edit a cell |
| Enter / Tab while editing | Save and move |
| Alt + Enter while editing | Insert a line break |
| Escape | Cancel the current cell edit or return to Space |
| Ctrl + A / C / X / V | Select used cells, copy or cut cells, or paste cells |
| Delete / Backspace | Clear selected cells and their attachments |
| Alt + arrows | Resize the selected row or column |
| Ctrl + Page Up / Page Down | Switch worksheets |
| Shift + F10 | Open the selected cell's context menu |

Paste plain text or tab-separated cells directly from the clipboard. Forge also accepts a single copied local file or clipboard image. Copy and cut preserve attachment references when pasting within the same project. Grid edits are saved with project history.

## File exchange

**Import** opens the native file picker for CSV, TSV or Excel `.xlsx`. For CSV and TSV, select the delimiter, header option and column types in the preview. Forge validates all rows and reports source row and column numbers. XLSX keeps worksheet names and values from each sheet. New workbooks take the imported filename without its extension. Forge treats CSV and TSV formula-like content as text and reads XLSX formula cells from the values saved in the file.

**Export** opens the native Save dialog. XLSX exports all worksheets. CSV and TSV export the active worksheet. Forge quotes each delimited field and doubles embedded quotes. String values that could be interpreted as formulas start with the visible prefix `text: ` in delimited exports. Exported cells include attachment filenames. Forge keeps the attached images and documents with the project. Forge verifies the source revision before writing and publishes the completed file at a new path.

## Data and limits

The `forge.dataset` schema 1 Portal supports the original single table payload and the workbook payload. A workbook stores its title, ordered sheets, row identities, raw cell text, column types, sizes, and asset references. Number, boolean and Gregorian date columns retain their validated typed values. A cell edit retains the row identifier.

CSV and TSV accept up to 512 KiB of UTF-8 input, 2,000 data rows, 256 columns, and 4,096 UTF-8 bytes per cell. XLSX accepts up to 8 MiB compressed, 32 MiB expanded, 16 sheets, and 2,001 rows of 256 columns per sheet. The serialized Plain is limited to 1 MiB. Attachment bytes are stored separately as project assets.

**Data** is shown for the `rows` output, which publishes `TabularData`. `datasetWorkbook` and `linkedDataset` return the whole saved workbook, including all sheets and attachment references. The active sheet is a view preference. `datasetPage` continues to serve the first sheet as pages of raw and typed values with stable row identifiers, optional filtering and sorting, and a source revision. Reads of a workbook with linked worksheets use a digest of its current cells. An unlinked workbook uses the digest of its saved Portal payload.

Drop a CSV, TSV or XLSX file onto Space and connect the file's **Data** output to the Dataset **Data** input. Forge copies the table into the book when the link is created. CSV and TSV use the first row as column names. XLSX adds all worksheets. The first import replaces the untouched blank book. Existing sheets stay in place and incoming sheets with duplicate names receive a numeric suffix. File-linked sheets can be edited and stay open while their incoming connection is active. Disconnecting unlocks the saved sheet for closing.

Connect **Palette** or **Checklist → Data** to Dataset's **Data** input to show each source in a separate linked worksheet. A linked worksheet is read-only and updates when its source changes. Palette uses the current swatches in descending share, with HEX, RGB, CMYK and a numeric share in percent. Checklist lists all tasks in their current order, with a status and UTC completion timestamp when recorded. Removing the connection removes its linked worksheet. The Dataset output and XLSX export include linked worksheets.

Connect **Metadata → Metadata** to **Dataset → Data** to list the current inspection in one linked worksheet. It uses File #, Group, Field, Value and Origin columns. File numbers follow the inspector order, including when names repeat. The collection summary and analysis provenance follow the per-file records. GPS availability is included when detected. Coordinate values use the inspector's explicit reveal action.

Connect **Intelligent → Data** to a Dataset, choose it under **Result destination**, then review and send the request. **Save result and fill Dataset** saves the response and a worksheet in one undoable edit. Forge expects a JSON object with `columns` and `rows` and accepts strings, numbers, booleans and empty cells. Intelligent can use a Dataset as a reviewed source and write a new worksheet to it explicitly.
