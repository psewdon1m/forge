
export const layoutImageFormats: readonly string[];
export const layoutMediaFormats: readonly string[];
export function layoutLocalKey(assetId: string): string;
export function layoutLinkedKey(nodeId: string, assetId: string, single: boolean): string;
