export const officeArchiveName = 'office.tar.gz';
export const officeDescriptorName = 'office-runtime.json';
export const maxOfficeArchiveBytes = 256 * 1024 * 1024;
const sha256 = /^[a-f0-9]{64}$/u;
const revision = /^[a-f0-9]{40}$/u;

export function validOfficeDescriptor(value) {
  return value?.schemaVersion === 1 && Object.keys(value).length === 5 && typeof value.commitSha === 'string' && revision.test(value.commitSha) &&
    Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= maxOfficeArchiveBytes &&
    typeof value.sha256 === 'string' && sha256.test(value.sha256) && Array.isArray(value.imageIds) && value.imageIds.length > 0 && value.imageIds.length <= 4 &&
    new Set(value.imageIds).size === value.imageIds.length && value.imageIds.every(id => typeof id === 'string' && sha256.test(id));
}
