import type { AssetFormat, ModelFormat } from './project-api';

export function modelFormat(format: AssetFormat | null): format is ModelFormat {
  return format === 'obj' || format === 'fbx' || format === 'gltf' || format === 'glb' ||
    format === 'usd' || format === 'abc' || format === 'step';
}
