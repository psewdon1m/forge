export const layoutImageFormats = Object.freeze({
  svg: 'SVG', pdf: 'PDF', png: 'PNG', jpeg: 'JPEG', webp: 'WebP', tiff: 'TIFF',
});
export const layoutJobLimit = 20;

const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 100;
const folder = value => typeof value === 'string' && value.length <= 32767 && !value.includes('\0');
const frameIds = value => Array.isArray(value) && value.length <= 20 && value.every(identifier) && new Set(value).size === value.length;
const format = value => typeof value === 'string' && Object.hasOwn(layoutImageFormats, value);
const jobKinds = ['images', 'presentation', 'layout-data'];

function validJob(job) {
  return job && identifier(job.id) && typeof job.name === 'string' && job.name.length <= 100 &&
    jobKinds.includes(job.kind) && typeof job.active === 'boolean' && folder(job.folder) && format(job.format) &&
    (job.resolution === undefined || ['original', 'screen'].includes(job.resolution)) &&
    frameIds(job.frameIds) && typeof job.pdfName === 'string' && job.pdfName.length <= 100;
}

export function readLayoutJobs(value) {
  if (typeof value !== 'string') return [];
  const jobs = JSON.parse(value);
  if (!Array.isArray(jobs) || jobs.length > layoutJobLimit || !jobs.every(validJob) ||
    new Set(jobs.map(job => job.id)).size !== jobs.length) throw new Error('Invalid Framework export jobs.');
  return jobs;
}

export function validLayoutExport(value) {
  if (value?.mode === 'svg') return true;
  if (value?.mode === 'jobs') return value.jobId === undefined || identifier(value.jobId);
  return value?.mode === 'quick' && folder(value.folder) && !!value.folder && format(value.format) &&
    (value.frameIds === undefined || frameIds(value.frameIds) && value.frameIds.length > 0);
}

export function layoutExportPlan(config, request) {
  if (request?.mode === 'svg' || !request && config.layoutJobs === undefined) return undefined;
  if (request?.mode === 'quick') return [{ ...request, kind: 'images', name: 'Quick export' }];
  const jobs = readLayoutJobs(config.layoutJobs);
  if (request?.jobId === undefined) return jobs.filter(job => job.active);
  const job = jobs.find(job => job.id === request.jobId);
  if (!job) throw new Error('This Framework export job is unavailable.');
  return [job];
}
