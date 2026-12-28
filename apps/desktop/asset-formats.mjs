const cameraRawExtensions = ['dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'rw2', 'rwl',
  'orf', 'pef', 'srw', 'mrw', 'iiq', 'mos', '3fr', 'fff', 'kdc', 'dcr', 'dcs', 'erf', 'mef', 'x3f', 'ari'];
export const displayImageFormats = ['exr', 'raw', 'tiff', 'heic', 'avif', 'psd', 'psb'];
export const imageFormats = ['png', 'jpeg', 'webp', 'gif', ...displayImageFormats];
export const videoFormats = ['webm', 'mp4', 'mov', 'mkv'];
export const vectorFormats = ['svg', 'svgz', 'pdf', 'ai', 'eps'];
export const modelFormats = ['obj', 'fbx', 'gltf', 'glb', 'usd', 'abc', 'step'];
export const supportedAssetFormats = [
  ...imageFormats, ...videoFormats, ...vectorFormats, ...modelFormats, 'txt', 'py', 'md', 'html', 'docx', 'odt', 'pptx', 'csv', 'tsv', 'xlsx', 'json',
  'wav', 'mp3', 'flac', 'aac', 'm4a', 'zip', '7z', 'rar', 'exe', 'dll', 'ttf', 'otf', 'ttc', 'woff', 'woff2',
];
const aliases = { png: ['apng'], jpeg: ['jpg'], raw: cameraRawExtensions, tiff: ['tif'], heic: ['heif'], mov: ['prores'], ttc: ['otc'], eps: ['epsf'],
  html: ['htm'], usd: ['usda', 'usdc', 'usdz'], step: ['stp'] };

export function assetExtensions(format) {
  return [...(aliases[format] ?? []), format];
}
