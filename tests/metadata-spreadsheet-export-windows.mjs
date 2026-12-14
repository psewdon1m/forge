import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { CoreClient } from '../apps/desktop/core-client.mjs';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'inspector-worksheet-'));
const title = 'Inspection worksheet';
const project = path.join(run, title);
const installation = process.env.FORGE_TEST_INSTALLATION;
const active = installation && JSON.parse(await readFile(path.join(installation, 'active.json'), 'utf8'));
const slot = active && path.join(installation, 'slots', active.slot);
const executable = slot ? path.join(slot, 'resources', 'bin', 'forge-core.exe') : process.env.FORGE_DEV_CORE_EXECUTABLE;
assert(executable, 'Select the exact Windows candidate or dev Core');
const literals = ['=2+3', '+5+4', '-6+7', '@SUM(4,5)'];
const core = new CoreClient(executable);
const call = async (kind, args = {}) => {
  const reply = await core.request({ kind, ...args });
  assert(reply.ok, JSON.stringify(reply.error));
  return reply.value;
};

try {
  await call('createIn', { parent: run, title });
  await writeFile(path.join(project, 'source.json'), '{"operatorNote":"=3+7_INSPECTOR_PRIVATE"}');
  let revision = (await call('view')).revision;
  const apply = async change => {
    revision = (await call('apply', { request: { operationId: randomUUID(), baseRevision: revision, change } })).revision;
  };
  const portal = async kind => {
    const id = randomUUID();
    await apply({ kind: 'add', node: { id, label: kind, position: { x: 0, y: 0 },
      content: { kind: 'portal', typeId: 'forge.' + kind, schemaVersion: 1, plainId: randomUUID(), payload: '{}' } } });
    return id;
  };
  const directory = await portal('directory'), targetId = await portal('metadata'), dataset = await portal('dataset');
  const wire = (nodeId, portId, targetId, input) =>
    apply({ kind: 'connect', id: randomUUID(), source: { nodeId, portId }, target: { nodeId: targetId, portId: input } });
  await wire(directory, 'files', targetId, 'files');
  await wire(targetId, 'metadata', dataset, 'data');
  await apply({ kind: 'editDataset', id: dataset, edit: {
    kind: 'setCells', sheet: 0, row: 0, column: 0, values: [literals],
  } });
  await call('runMetadata', { request: { baseRevision: revision, operationId: randomUUID(), targetId } });
  const { workbook, sourceRevision } = await call('datasetWorkbook', { nodeId: dataset });
  assert(workbook.sheets.some(sheet => sheet.name === 'Inspection results'));
  assert(!JSON.stringify(workbook).includes('INSPECTOR_PRIVATE'));
  const exportSheet = async (sheet, suffix, revision = sourceRevision, name = 'sheet') => {
    const destination = path.join(run, `${name}-${sheet}.${suffix}`);
    await call('exportWorkbook', { nodeId: dataset, sourceRevision: revision, sheet, destination });
    return { destination, bytes: await readFile(destination) };
  };
  const csv = await exportSheet(0, 'csv');
  const tsv = await exportSheet(0, 'tsv');
  for (const literal of literals) {
    assert(csv.bytes.toString().includes('text: ' + literal), literal);
    assert(tsv.bytes.toString().includes('text: ' + literal), literal);
  }
  const report = await exportSheet(1, 'csv');
  assert.match(report.bytes.toString(), /JSON/);
  assert(!report.bytes.toString().includes('INSPECTOR_PRIVATE'));
  const xlsx = await exportSheet(1, 'xlsx');
  const entries = unzipSync(xlsx.bytes);
  const sheetXml = strFromU8(entries['xl/worksheets/sheet1.xml']);
  assert.match(sheetXml, /t="s"/);
  for (const [file, bytes] of Object.entries(entries)) assert.doesNotMatch(strFromU8(bytes), /<f(?:\s|>)|INSPECTOR_PRIVATE/u, file);
  const { workbook: opened } = await call('datasetRead', { path: xlsx.destination });
  assert.deepEqual(opened.sheets[0].rows[0].cells.slice(0, literals.length), literals);
  assert(opened.sheets.some(sheet => sheet.name === 'Inspection results'));
  await apply({ kind: 'setMetadataData', id: targetId, detailed: true });
  const { workbook: privateBook, sourceRevision: privateRevision } = await call('datasetWorkbook', { nodeId: dataset });
  const privateIndex = privateBook.sheets.findIndex(sheet => sheet.name === 'Inspection details' && !sheet.publicReport);
  assert(privateIndex > 0);
  assert(privateBook.sheets[privateIndex].rows.some(row => row.cells[2] === 'Name' && row.cells[3] === 'source.json'));
  const privateExport = await exportSheet(privateIndex, 'xlsx', privateRevision, 'private');
  const { workbook: privateOpened } = await call('datasetRead', { path: privateExport.destination });
  assert.deepEqual(privateOpened.sheets[privateIndex].rows.slice(1).map(row => row.cells.slice(0, 5)),
    privateBook.sheets[privateIndex].rows.map(row => row.cells.slice(0, 5)));
  const evidence = { outcome: 'PASS', run, installed: Boolean(slot), coreSha256: createHash('sha256').update(await readFile(executable)).digest('hex'),
    formulaLikeDatasetTextNeutralizedInCsvAndTsv: true, xlsxStringRoundTrip: true, privateInspectionTextFiltered: true,
    detailedInspectionXlsxRoundTrip: true };
  await writeFile(path.join(run, 'observations.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} finally { core.close(); }
