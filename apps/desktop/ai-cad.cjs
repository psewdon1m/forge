const { workerData, parentPort } = require('node:worker_threads');
const { readFile } = require('node:fs/promises');
const initialize = require('occt-import-js');
(async () => {
  const lib = await initialize();
  const opts = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: workerData.deep ? 0.00025 : 0.001,
    angularDeflection: workerData.deep ? 0.25 : 0.5,
  };
  const loader = /\.brep$/i.test(workerData.file)
    ? 'ReadBrepFile'
    : /\.ig(es|s)$/i.test(workerData.file)
      ? 'ReadIgesFile'
      : 'ReadStepFile';
  const result = lib[loader](await readFile(workerData.file), opts);
  if (!result.success || !result.meshes.length) throw Error('CAD geometry unavailable.');
  let total = 0,
    points = 0;
  const blocks = result.meshes.map((mesh, i) => {
    const vertices = mesh.attributes.position.array.length / 3;
    const triangles = mesh.index.array.length / 3;
    total += triangles;
    points += vertices;
    return {
      address: 'Shape ' + (i + 1),
      text: (mesh.name || 'CAD') + ' · ' + vertices + ' vertices · ' + triangles + ' triangles',
      data: { vertices, triangles },
    };
  });
  blocks.push({
    address: 'Geometry',
    text: points + ' tessellated vertices · ' + total + ' triangles',
    data: {
      definition: 'OCCT tessellation',
      ...opts,
      vertices: points,
      triangles: total,
    },
  });
  parentPort.postMessage({ blocks, warnings: [] });
})().catch((e) => parentPort.postMessage({ error: e.message }));
