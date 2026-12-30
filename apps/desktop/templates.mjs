import { visibleSpace } from './space-visibility.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile, lstat, open } from 'node:fs/promises';
import path from 'node:path';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const models = { selectObject: 'sam3', autoMask: 'biRefNetV2', parallax: 'parallax' };
const options = { interactive: true };
const invalid = message => ({ ok: false, error: { code: 'INVALID_INPUT', message } });
const success = value => ({ ok: true, value });
const fileName = asset => asset.versionId + path.extname(asset.name);

function validate(canvas, graph) {
  if (!graph || !Array.isArray(graph.groups)) return false;
  const space = canvas === 'space';
  const nodes = space ? graph?.nodes : graph?.elements;
  const links = space ? graph?.links : graph?.lines;
  const group = graph.groups[0];
  if ((!space && canvas !== 'pipeline') || !Array.isArray(nodes) || !Array.isArray(links) ||
      graph.groups?.length !== 1 || !Array.isArray(group?.members) || !uuid.test(group.id) ||
      !nodes.length || nodes.length > (space ? 25000 : 500) || !nodes.every(node => uuid.test(node?.id)) ||
      (!space && nodes.some(node => node.asset))) return false;
  const ids = new Set(nodes.map(node => node.id));
  return ids.size === nodes.length && group.members.length === ids.size &&
    new Set(group.members).size === ids.size && group.members.every(id => ids.has(id)) &&
    links.every(link => ids.has(space ? link.source?.nodeId : link.from) && ids.has(space ? link.target?.nodeId : link.to));
}

async function dependencies(canvas, graph, assets, staging) {
  const required = new Set();
  const pipeline = elements => {
    for (const item of elements ?? []) {
      const model = Object.hasOwn(models, item.kind) && models[item.kind];
      if (model) required.add(model);
    }
  };
  if (canvas === 'pipeline') pipeline(graph.elements);
  else for (const { content } of graph.nodes) {
    if (content.kind !== 'portal') continue;
    const payload = JSON.parse(content.payload);
    if (content.typeId === 'forge.pipeline') pipeline(payload.canvas?.elements);
    if (content.typeId === 'forge.metadata-cleaner') {
      for (const asset of assets.filter(item => item.format === 'usd')) {
        const file = await open(path.join(staging, fileName(asset)), 'r');
        try {
          const header = Buffer.alloc(8);
          await file.read(header, 0, header.length, 0);
          if (header.toString('ascii') === 'PXR-USDC') required.add('openUsd');
        } finally {
          await file.close();
        }
      }
    }
    // Metadata Inspection and Research choose their analysis provider at run time.
    // A saved transcript is already materialized and does not need a model to open.
  }
  return [...required];
}

function preview(canvas, graph, sizes) {
  const space = canvas === 'space';
  const nodes = (space ? graph.nodes : graph.elements).map(node => {
    const size = space ? node.size ?? sizes[node.id] ?? { width: 232, height: 116 } : node;
    const arrow = space && node.content.typeId === 'forge.space.arrow' ? JSON.parse(node.content.payload) : undefined;
    return { id: node.id, color: node.color, ...node.position, width: size.width, height: size.height,
      arrow: arrow?.points ? { points: arrow.points } : undefined };
  });
  const groups = graph.groups.filter(group => group.frame).map(({ id, color, frame }) =>
    ({ id, color, ...frame.position, ...frame.size }));
  const links = space ? graph.links.map(link => [link.source.nodeId, link.target.nodeId]) :
    graph.lines.map(line => [line.from, line.to]);
  return { nodes, groups, links };
}

function describe({ id, name, canvas, graph, preview, assets, components, inputs }) {
  // Older templates already store the labels in the graph. Keep the preview independent of the file payloads.
  const space = canvas === 'space' ? visibleSpace(graph) : undefined;
  const labels = new Map((space?.nodes ?? graph.elements).map(node => [node.id, {
    label: node.label, kind: canvas === 'pipeline' ? node.kind : node.content.kind,
  }]));
  const nodes = preview.nodes.filter(node => labels.has(node.id)).map(node => ({ ...node, ...labels.get(node.id) }));
  if (space && nodes.length !== preview.nodes.length) {
    const groups = preview.groups.filter(group => space.groups.some(item => item.id === group.id));
    const links = preview.links.filter(([from, to]) => labels.has(from) && labels.has(to));
    preview = { ...preview, groups, links };
  }
  return { id, name, canvas, preview: { ...preview, nodes }, files: assets.length, components, inputs };
}

async function verifyFile(file, asset) {
  const info = await lstat(file);
  if (!info.isFile() || info.size !== asset.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === asset.sha256;
}

export function templateLibrary(profile, request, withPresets, componentStatus) {
  const root = path.join(profile, 'Templates');
  const directory = id => path.join(root, id);

  async function read(id, canvas) {
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid template id');
    const file = path.join(directory(id), 'template.json');
    const entry = JSON.parse(await readFile(file, 'utf8'));
    if (entry.version !== 1 || entry.id !== id || (canvas && entry.canvas !== canvas) ||
        !validate(entry.canvas, entry.graph) || !Array.isArray(entry.assets) ||
        !entry.assets.every(asset => uuid.test(asset.versionId)) || !Array.isArray(entry.components) ||
        !Array.isArray(entry.inputs) || typeof entry.name !== 'string') throw new Error('Invalid template');
    return entry;
  }

  async function list() {
    await mkdir(root, { recursive: true });
    const entries = await readdir(root, { withFileTypes: true });
    const items = [];
    for (const item of entries) {
      if (!item.isDirectory() || !uuid.test(item.name)) continue;
      try { items.push(describe(await read(item.name))); } catch { continue; }
    }
    return success(items.sort((left, right) => left.name.localeCompare(right.name)));
  }

  async function save(input) {
    const { canvas, graph, sizes = {}, inputs = [] } = input;
    const name = typeof input.name === 'string' && input.name.trim();
    if (!name || name.length > 240 || !validate(canvas, graph) ||
        !Array.isArray(inputs) || !inputs.every(value => typeof value === 'string')) return invalid('Invalid group or template name.');
    const current = await request(input, { kind: 'view', renderEditorOutputs: false }, options);
    if (!current.ok) return current;
    if (current.value.revision !== input.baseRevision) return invalid('The project changed. Save the group again.');
    const space = current.value.space;
    const owner = canvas === 'space' ? space : JSON.parse(space.nodes.find(node =>
      node.id === input.nodeId && node.content.typeId === 'forge.pipeline')?.content.payload ?? '{}').canvas;
    if (!owner?.groups?.some(group => group.id === graph.groups[0].id)) return invalid('The group is no longer available.');
    const available = new Set((canvas === 'space' ? owner.nodes : owner.elements).map(node => node.id));
    if (graph.groups[0].members.some(id => !available.has(id))) return invalid('The group changed. Save it again.');
    let assets = [];
    if (canvas === 'space') {
      graph.nodes = withPresets(input.projectId, graph.nodes);
      const result = await request(input, { kind: 'templateAssets', nodes: graph.nodes }, options);
      if (!result.ok) return result;
      assets = result.value;
    }
    const id = randomUUID();
    const staging = directory('.saving-' + id);
    await mkdir(root, { recursive: true });
    await mkdir(staging);
    let complete = false;
    try {
      for (const asset of assets) {
        const destination = path.join(staging, fileName(asset));
        const exported = await request(input, { kind: 'exportClipboardAsset', template: true,
          versionId: asset.versionId, destination }, options);
        if (!exported.ok) return exported;
      }
      const entry = { version: 1, id, name, canvas, graph, assets, inputs,
        components: await dependencies(canvas, graph, assets, staging), preview: preview(canvas, graph, sizes) };
      await writeFile(path.join(staging, 'template.json'), JSON.stringify(entry), { flag: 'wx' });
      await rename(staging, directory(id));
      complete = true;
      return success(describe(entry));
    } finally {
      if (!complete) await rm(staging, { recursive: true, force: true });
    }
  }

  async function load({ id, canvas }) {
    const entry = await read(id, canvas);
    const status = entry.components.length ? await componentStatus() : [];
    const missing = entry.components.filter(key => !status.some(item => item.id === key && item.state === 'installed'));
    return success({ graph: entry.canvas === 'pipeline' ? entry.graph : undefined, inputs: entry.inputs, missing });
  }

  async function insert(input, requestBody) {
    const entry = await read(requestBody.change.templateId, 'space');
    const { position } = requestBody.change;
    if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) return invalid('Invalid template position.');
    const { nodes, groups, links } = entry.graph;
    const origin = groups[0].frame?.position ?? { x: Math.min(...nodes.map(node => node.position.x)),
      y: Math.min(...nodes.map(node => node.position.y)) };
    const offset = point => ({ x: point.x + position.x - origin.x, y: point.y + position.y - origin.y });
    const change = { kind: 'paste', nodes: nodes.map(node => ({ ...node, position: offset(node.position) })),
      groups: groups.map(group => group.frame ? { ...group, frame: { ...group.frame, position: offset(group.frame.position) } } : group), links };
    const attachments = [];
    for (const asset of entry.assets) {
      const source = path.join(directory(entry.id), fileName(asset));
      if (!await verifyFile(source, asset)) return invalid('A template file is missing or has changed.');
      attachments.push({ asset, source });
    }
    return request(input, { kind: 'pasteClipboard', template: true, request: { ...requestBody, change }, attachments }, options);
  }

  async function remove({ id, canvas }) {
    await read(id, canvas);
    const trash = directory('.deleted-' + id);
    await rename(directory(id), trash);
    await rm(trash, { recursive: true, force: true });
    return success(null);
  }

  return { list, save, load, insert, remove };
}
