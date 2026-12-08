import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

export function pdfAuthorRevision(bytes, author) {
  const trailer = /trailer\s*<<([\s\S]*?)>>\s*startxref\s*(\d+)\s*%%EOF\s*$/u.exec(bytes.toString('latin1'));
  assert(trailer);
  const objectCount = Number(/\/Size (\d+)/u.exec(trailer[1])[1]);
  const root = /\/Root (\d+ \d+ R)/u.exec(trailer[1])[1];
  assert.match(author, /^[A-Z_ ]+$/u);
  const entry = `\n${objectCount} 0 obj\n<< /Author (${author}) >>\nendobj\n`;
  const appendix = `xref\n${objectCount} 1\n${String(bytes.length + 1).padStart(10, '0')} 00000 n \n`
    + `trailer\n<< /Size ${objectCount + 1} /Root ${root} /Info ${objectCount} 0 R /Prev ${trailer[2]} >>\n`
    + `startxref\n${bytes.length + Buffer.byteLength(entry)}\n%%EOF\n`;
  return Buffer.concat([bytes, Buffer.from(entry + appendix)]);
}

export function onePagePdf(text, { width = 500, height = 200 } = {}) {
  const stream = 'BT /F1 24 Tf 35 110 Td (' + text + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height + '] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(pdf + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

export function oneParagraphDocx(text) {
  return wordDocument('<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>');
}

export function formattedDocx() {
  return wordDocument(
    '<w:p><w:pPr><w:ind w:left="720"/><w:spacing w:after="360"/></w:pPr>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:b/><w:sz w:val="48"/><w:color w:val="1D4E89"/></w:rPr>' +
    '<w:t>Formatted heading</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:ind w:left="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:i/></w:rPr>' +
    '<w:t>First page body</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Second page heading</w:t></w:r></w:p>' +
    '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Second page table cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1080" w:left="1800"/></w:sectPr>',
  );
}

function wordDocument(body) {
  const entries = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>'],
  ];
  return zipEntries(entries);
}

export function oneWorksheetXlsx(value) {
  return worksheetWorkbook([{ name: 'Example', rows: [[1, { A: value }]] }]);
}

export function worksheetWorkbook(sheets) {
  const base = 'http://schemas.openxmlformats.org/';
  const spreadsheet = base + 'spreadsheetml/2006/main';
  const connections = base + 'officeDocument/2006/relationships';
  const relations = base + 'package/2006/relationships';
  const paths = sheets.map((_, index) => 'worksheets/sheet' + (index + 1) + '.xml');
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  return zipEntries([
    ['[Content_Types].xml', '<Types xmlns="' + base + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      paths.map(file => '<Override PartName="/xl/' + file + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>'],
    ['_rels/.rels', '<Relationships xmlns="' + relations + '"><Relationship Id="rId1" Type="' + connections + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + connections + '"><sheets>' +
      sheets.map(({ name }, index) => '<sheet name="' + escape(name) + '" sheetId="' + (index + 1) + '" r:id="rId' + (index + 1) + '"/>').join('') +
      '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="' + relations + '">' +
      paths.map((file, index) => '<Relationship Id="rId' + (index + 1) + '" Type="' + connections + '/worksheet" Target="' + file + '"/>').join('') +
      '</Relationships>'],
    ...sheets.map(({ rows }, index) => ['xl/' + paths[index], '<worksheet xmlns="' + spreadsheet + '"><sheetData>' +
      rows.map(([row, cells]) => '<row r="' + row + '">' + Object.entries(cells).map(([column, value]) => {
        const tag = '<c r="' + column + row + '"';
        return typeof value === 'string' ? tag + ' t="inlineStr"><is><t>' + escape(value) + '</t></is></c>'
          : tag + '><f>' + escape(value.formula) + '</f></c>';
      }).join('') + '</row>').join('') +
      '</sheetData></worksheet>']),
  ]);
}

function zipEntries(entries) {
  const files = [];
  const directory = [];
  let localOffset = 0;
  for (const [name, contents] of entries) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(contents);
    const crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    files.push(local, filename, bytes);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(localOffset, 42);
    directory.push(central, filename);
    localOffset += local.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((size, chunk) => size + chunk.length, 0), 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...files, ...directory, end]);
}
