# Schematic Plain v1

Open **Schematic** from Space. Add Notes and Checklists from the toolbar or context menu. Open the canvas context menu to draw a rectangle, ellipse, diamond, straight arrow or Bézier arrow. Hold Shift to constrain a figure to 1:1 while drawing or resizing, or to add cubic segments to a Bézier arrow. Start from an object's context menu or finish over another object to anchor an arrow. Attached ends follow those objects as they move.

Schematic uses the Space pan, zoom, minimap, snapping and Fit all controls. Press Space twice for Fit all. Schematic edits are saved automatically and participate in the project Undo/Redo history and backups.

## Portable JSON

**Import canvas** adds the contents of a portable Schematic JSON to the current canvas as one edit. Imported objects receive new IDs and retain their connections. Use **Import files** to put a JSON file on the canvas as a File card. The Core export API can write a saved Schematic to a new JSON file and preserves an occupied destination. Desktop **Export PDF** fits the complete canvas onto one page using vector linework and text. Raster image cards use the full decoded image. The saved camera does not affect the PDF.

Files end in `.json`. The open format is UTF-8 JSON with optional UTF-8 BOM on input. Export produces UTF-8 without BOM. The envelope has exactly three fields. `format` is `forge-scheme`, `schemaVersion` is 1 and `document` has ordered `elements` and `lines` arrays and a `viewport`.

```json
{
  "format": "forge-scheme",
  "schemaVersion": 1,
  "document": {
    "elements": [
      {"id":"93003da1-6fb2-42bf-9a03-a748b05d0721","kind":"rectangle","position":{"x":45,"y":42},"width":146,"height":76,"text":"Camera"},
      {"id":"6d0c41bd-2eb1-4d7e-a528-1f0170007429","kind":"ellipse","position":{"x":237,"y":42},"width":146,"height":76,"text":"Lighting"}
    ],
    "lines": [
      {"id":"89bf2664-6a0b-4b74-8ca6-ad5e2d98d03d","from":"93003da1-6fb2-42bf-9a03-a748b05d0721","to":"6d0c41bd-2eb1-4d7e-a528-1f0170007429","route":"orthogonal","text":"Key light"}
    ],
    "viewport":{"x":0,"y":0,"zoom":1}
  }
}
```

| Field | Validation |
| --- | --- |
| Document | At most 500 elements and 1,000 connections. Element, task and connection IDs are non-nil UUIDs unique across the document. |
| Element | `kind` is `rectangle`, `ellipse`, `diamond`, `note`, `checklist`, `arrow`, or the legacy kinds `text` and `line`. `position` is the top-left coordinate in canvas units. Integer `width` and `height` are 16–2048 except for arrows, which can span the canvas. Figures accept an optional integer `angle` from 0 to 359 degrees clockwise. A checklist can have up to 100 `items` with `id`, `label`, `done` and optional `completion` with the same format as the Space Checklist. |
| Arrow | The `arrow` field contains `kind`, normalized `points` and optional `from` and `to` element IDs. Straight arrows have two points. Cubic Bézier arrows have a start point and three points per segment, up to 193 points total. |
| Connection | `from` and `to` reference distinct elements in this document. Free lines and arrows cannot be endpoints. Each unordered endpoint pair identifies at most one connection. `route` is `straight` or `orthogonal`. Optional `sourcePort: "text"` marks a live text connection from a Note or Checklist to a Note. A Note accepts up to eight such inputs. Live text connections cannot form cycles. |
| Coordinates and view | Finite `x` and `y` in −1,000,000 to 1,000,000. `viewport.zoom` is finite and in 0.05–8. |
| Labels | `text` is a plain-text string up to 4,096 UTF-8 bytes, or 256 KiB on a Note or legacy Text element. An empty string is valid. Of control characters, only LF, CR and tab are accepted. |
| Limits | Input file at most 1 MiB. Canonical document at most 512 KiB. Unknown fields and versions are rejected. |

## Adapter and Data Links

Existing projects with the original Scheme label open as Schematic. The Schematic UI reuses the existing pinned `@xyflow/react@12.12.1` dependency for node dragging, selection, edges and viewport. The adapter maps Forge elements and connections to React Flow nodes and edges at render time. Project snapshots store a `forge.scheme` portal with `schemaVersion: 1` and the JSON-encoded `document` as its payload. The format above defines interoperability independently of the React Flow renderer. [React Flow data model](https://reactflow.dev/api-reference/types/react-flow-json-object).

- **Data** uses port ID `graph` and provides **GraphData** as ordered `elements` and `lines` with a SHA-256 `sourceRevision`. The graph includes labels, checklist states, geometry and arrow endpoints. Intelligent can use it as structured context. An optional expected revision detects changed contents. Camera movement leaves the graph revision unchanged.
- Existing links to the legacy `text` port continue to resolve their original text projection.
- Copy and paste and portable JSON import create new IDs and remap the connections within the copied graph.

Run `node tests/scheme-desktop.mjs` after building the desktop and Core to replay the Windows editor, portable format, restart and Intelligent graph checks.
