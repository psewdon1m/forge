import type { LayoutAsset } from './layout-artwork.mjs';
export * from './layout-media-source.mjs';
export function layoutImage(source: { file: string; format: string }, scratch: string, rendererDirectory: string, fullResolution?: boolean): Promise<LayoutAsset>;
