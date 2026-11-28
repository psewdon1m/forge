import { open, writeFile } from 'node:fs/promises';
import path from 'node:path';

const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const contentTypes = xmlDeclaration +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';
const relationships = xmlDeclaration +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

function wordText(text) {
  const xml = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<w:t xml:space="preserve">' + xml.replaceAll('\t', '</w:t><w:tab/><w:t xml:space="preserve">') + '</w:t>';
}

export async function writeWorkflowDocx(directory, destination, request, readPages) {
  const documentPath = path.join(directory, 'document.xml');
  const document = await open(documentPath, 'wx');
  let size = 0;
  const addXml = async xml => {
    size += Buffer.byteLength(xml);
    if (size > 16 * 1024 * 1024) throw new Error('The extracted text exceeds the DOCX size limit.');
    await document.writeFile(xml);
  };
  try {
    await addXml(xmlDeclaration + '<w:document xmlns:w="' + wordNamespace + '"><w:body>');
    await readPages(async (page, bytes) => {
      const lines = Buffer.from(bytes).toString('utf8').replace(/\n$/, '').split('\n');
      const paragraphs = lines.map((line, index) => {
        const pageBreak = page > 1 && index === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
        return '<w:p>' + pageBreak + '<w:r>' + wordText(line) + '</w:r></w:p>';
      });
      await addXml(paragraphs.join(''));
    });
    await addXml('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
      '</w:sectPr></w:body></w:document>');
  } finally { await document.close(); }

  const typesPath = path.join(directory, 'types.xml');
  const relationshipsPath = path.join(directory, 'relationships.xml');
  await writeFile(typesPath, contentTypes, { flag: 'wx' });
  await writeFile(relationshipsPath, relationships, { flag: 'wx' });
  await request({ kind: 'workflowZip', paths: [
    ['[Content_Types].xml', typesPath], ['_rels/.rels', relationshipsPath], ['word/document.xml', documentPath],
  ], destination, level: 6 });
}
