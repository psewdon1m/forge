import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

const pkg = 'http://schemas.openxmlformats.org/package/2006';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export function reviewedWordFixture({ reviewed = false, visibleObject = false, picture = null, embeddedWorkbook, savedWorksheetPicture } = {}) {
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = '<w:r><w:t>VISIBLE WORD FINAL</w:t></w:r>';
  const text = reviewed
    ? `<w:commentRangeStart w:id="3"/><w:del w:id="1" w:author="PRIVATE AUTHOR"><w:r><w:delText>PRIVATE OLD TEXT</w:delText></w:r></w:del><w:ins w:id="2" w:author="PRIVATE EDITOR">${body}</w:ins><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>`
    : body + '<w:r/>';
  const relationship = (id, type, target) => `<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"/>`;
  const picturePart = picture === 'drawing'
    ? '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<wp:inline><wp:extent cx="1524000" cy="889000"/><wp:docPr id="7" name="Reference preview"/>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
      '<pic:nvPicPr><pic:cNvPr id="7" name="Reference preview"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="rId8"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1524000" cy="889000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>'
    : picture
      ? '<w:object xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">' +
        '<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:120pt;height:70pt" o:ole="">' +
        `<v:imagedata r:id="rId8"${picture === 'cropped' ? ' cropleft="0.25"' : ''} o:title="PRIVATE_OLE_TITLE"/></v:shape>` +
        `<o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" ShapeID="_x0000_i1025" DrawAspect="${picture === 'icon' ? 'Icon' : 'Content'}" ObjectID="_89123456" r:id="rId7"/>` +
        '</w:object>'
      : visibleObject ? '<w:object r:id="rId7"/>' : '';
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${picture ? '<Default Extension="png" ContentType="image/png"/>' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${reviewed ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/embeddings/sheet.xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' : ''}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships">${relationship('rId1', 'officeDocument', 'word/document.xml')}</Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${word}" xmlns:r="${r}"><w:body><w:p>${text}${picturePart ? '<w:r>' + picturePart + '</w:r>' : ''}</w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  };
  let documentLinks = '';
  if (reviewed) {
    documentLinks += relationship('rId6', 'comments', 'comments.xml') + relationship('rId7', 'package', 'embeddings/sheet.xlsx');
    parts['word/comments.xml'] = `<w:comments xmlns:w="${word}"><w:comment w:id="3"><w:p><w:r><w:t>PRIVATE COMMENT</w:t></w:r></w:p></w:comment></w:comments>`;
    parts['word/embeddings/sheet.xlsx'] = embeddedWorkbook;
  }
  if (picture) {
    documentLinks += relationship('rId8', picture === 'wrong-type' ? 'package' : 'image', 'media/saved-worksheet.png');
    parts['word/media/saved-worksheet.png'] = savedWorksheetPicture;
  }
  if (documentLinks) parts['word/_rels/document.xml.rels'] = `<Relationships xmlns="${pkg}/relationships">${documentLinks}</Relationships>`;
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, content]) => [name, Buffer.from(content)])));
}

export async function assertSavedPreviewInPdf(picture, reference) {
  assert.deepEqual(picture, reference);
  const pdf = await PDFDocument.load(picture, { updateMetadata: false });
  assert.equal(pdf.getPageCount(), 1);
  const images = pdf.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.equal(images.length, 1);
  const image = images[0];
  const { dict } = image;
  const filter = dict.get(PDFName.of('Filter'))?.toString();
  assert.ok(filter === undefined || filter === '/FlateDecode');
  assert.equal(dict.get(PDFName.of('ColorSpace')).toString(), '/DeviceRGB');
  assert.equal(dict.get(PDFName.of('BitsPerComponent')).asNumber(), 8);
  const expectedSize = dict.get(PDFName.of('Width')).asNumber() * dict.get(PDFName.of('Height')).asNumber() * 3;
  assert.ok(expectedSize > 0 && expectedSize <= 60_000_000);
  const pixels = filter ? inflateSync(image.getContents(), { maxOutputLength: expectedSize }) : image.getContents();
  assert.equal(pixels.length, expectedSize);
  let matching = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    if (pixels[i] === 197 && pixels[i + 1] === 203 && pixels[i + 2] === 207) matching++;
  }
  assert(matching > 500, 'The saved workbook preview must be visible in the final page');
}
