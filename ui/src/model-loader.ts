import {
  AnimationClip, BufferGeometry, Color, Float32BufferAttribute, Group, LoadingManager, Mesh, MeshStandardMaterial,
  Object3D, Texture,
} from 'three';
import type { StepResult } from 'occt-import-js';
import type { ModelAsset, ModelFormat } from './project-api';

export type LoadedModel = { scene: Object3D; clips: AnimationClip[] };

function modelManager(base: string) {
  return new LoadingManager().setURLModifier(url => {
    if (/^(?:blob:|data:)/i.test(url)) return url;
    const resolved = new URL(url, base).href;
    if (!resolved.startsWith(base)) throw new Error('The model references a file outside its project folder.');
    return resolved;
  });
}

export async function loadModel(asset: ModelAsset, format: ModelFormat, signal: AbortSignal, src = asset.src): Promise<LoadedModel> {
  const manager = modelManager(asset.base);
  let resources = Promise.resolve();
  let finishResources: () => void = () => {};
  manager.onStart = () => { resources = new Promise(resolve => { finishResources = resolve; }); };
  manager.onLoad = () => finishResources();
  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error('Could not read the 3D file.');
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  const decode = () => new TextDecoder().decode(bytes);
  if (format === 'glb' || format === 'gltf' || format === 'abc') {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    const view = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes, asset.base);
    return { scene: view.scene, clips: view.animations };
  }
  if (format === 'fbx') {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    const scene = new FBXLoader(manager).parse(bytes, asset.base);
    await resources;
    return { scene, clips: scene.animations };
  }
  if (format === 'usd') {
    const { USDLoader } = await import('three/addons/loaders/USDLoader.js');
    const scene = await new Promise<Group>((resolve, reject) => {
      new USDLoader(manager).parse(bytes, asset.base, resolve, reject);
    });
    return { scene, clips: scene.animations };
  }
  if (format === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    const loader = new OBJLoader(manager);
    const text = decode();
    const library = /^\s*mtllib[ \t]+([^\r\n]+)$/m.exec(text)?.[1]?.trim();
    if (library) {
      const url = manager.resolveURL(library);
      const source = await fetch(url, { signal });
      if (source.ok) {
        const { MTLLoader } = await import('three/addons/loaders/MTLLoader.js');
        const materials = new MTLLoader(manager).parse(await source.text(), new URL('.', url).href);
        materials.preload();
        loader.setMaterials(materials);
      }
    }
    const scene = loader.parse(text);
    await resources;
    return { scene, clips: [] };
  }
  const data = JSON.parse(decode()) as StepResult;
  const material = (color?: [number, number, number] | null) =>
    new MeshStandardMaterial({ color: color ? new Color().setRGB(...color) : 0xb8bec7, roughness: .74 });
  const meshes = data.meshes.map(item => {
    const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(item.attributes.position.array, 3));
    geometry.setIndex(item.index.array);
    if (item.attributes.normal) geometry.setAttribute('normal', new Float32BufferAttribute(item.attributes.normal.array, 3));
    else geometry.computeVertexNormals();
    const materials = [material(item.color)];
    for (const face of item.brep_faces ?? []) {
      const materialIndex = face.color ? materials.push(material(face.color)) - 1 : 0;
      geometry.addGroup(face.first * 3, (face.last - face.first + 1) * 3, materialIndex);
    }
    const mesh = new Mesh(geometry, geometry.groups.length ? materials : materials[0]);
    mesh.name = item.name;
    return mesh;
  });
  function assembly(node: StepResult['root']): Group {
    const group = new Group();
    group.name = node.name;
    group.add(...node.meshes.map(index => meshes[index].clone()), ...node.children.map(assembly));
    return group;
  }
  return { scene: assembly(data.root), clips: [] };
}

export function disposeModel(model: Object3D) {
  model.traverse(item => {
    if (!(item instanceof Mesh)) return;
    item.geometry?.dispose();
    const materials = Array.isArray(item.material) ? item.material : [item.material];
    for (const material of materials) {
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      material.dispose();
    }
  });
}
