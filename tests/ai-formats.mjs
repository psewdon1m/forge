import { Acquisition } from '../apps/desktop/ai-acquisition.mjs';
import { ResearchStore } from '../apps/desktop/ai-store.mjs';
import { OfflineTools } from '../apps/desktop/ai-runtime.mjs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = await mkdtemp(path.resolve('.local/qualification/formats-'));
const s = new ResearchStore(root);
const cpu = new OfflineTools();
const acq = new Acquisition(s, cpu);
const signal = new AbortController().signal;
const check = async (value) => {
  const id = await acq.add('test', { kind: 'file', value });
  const entry = s.get('SELECT * FROM sources WHERE id=?', id);
  const result = await acq.decodeFile(entry.value, { depth: 'Standard' }, signal);
  console.log(entry.title, result.blocks.at(-1)?.text.slice(0, 110), result.warnings);
  assert.ok(result.blocks.at(-1).data.triangles);
};
try {
  const usd = path.join(root, 'mesh.usda');
  await writeFile(
    usd,
    '#usda 1.0\ndef Mesh "Triangle" {\n point3f[] points = [(0,0,0), (1,0,0), (0,1,0)]\n int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0,1,2]\n}\n'
  );
  await check(usd);
  const fbx = path.join(root, 'triangle.fbx');
  await writeFile(
    fbx,
    '; FBX 7.4.0 project file\nFBXHeaderExtension: {\n FBXHeaderVersion: 1003\n FBXVersion: 7400\n}\nObjects: {\n Geometry: 1, "Geometry::tri", "Mesh" {\n Vertices: *9 {\n a: 0,0,0,1,0,0,0,1,0\n }\n PolygonVertexIndex: *3 {\n a: 0,1,-3\n }\n }\n Model: 2, "Model::node", "Mesh" {\n }\n}\nConnections: {\n C: "OO",1,2\n C: "OO",2,0\n}\n'
  );
  await check(fbx);
  await check(path.resolve('node_modules/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.stp'));
} finally {
  s.close();
  cpu.close();
}
