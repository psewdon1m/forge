import { imageFormats, vectorFormats, videoFormats } from './asset-formats.mjs';

export const layoutImageFormats = [...imageFormats, ...vectorFormats];
export const layoutMediaFormats = [...layoutImageFormats, ...videoFormats];
export const layoutLocalKey = assetId => 'layout-media:' + assetId;
export const layoutLinkedKey = (nodeId, assetId, single) => single ? nodeId : nodeId + ':' + assetId;
