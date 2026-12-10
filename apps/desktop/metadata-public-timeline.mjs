import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const maxRecord = 1024 * 1024;
const sourceLimit = 512 * 1024 * 1024;
const trackCounts = ['frames', 'detectionFrames', 'ocrFrames', 'audioWindows', 'transcriptWindows', 'unavailableWindows', 'cues', 'lastMs'];
const statuses = ['complete', 'partial', 'unsupported', 'limit'];
const kinds = ['video', 'audio', 'subtitle'];
const speechCounts = ['decodedMs', 'asrMs', 'silenceMs', 'unavailableMs', 'skippedLimitMs'];

function numbers(record, fields) {
  return Object.fromEntries(fields.filter(field => Number.isSafeInteger(record[field]) && record[field] >= 0)
    .map(field => [field, record[field]]));
}

function track(record) {
  const coverage = { kind: kinds.includes(record.kind) ? record.kind : 'unknown',
    status: statuses.includes(record.status) ? record.status : 'unknown', ...numbers(record, ['index', ...trackCounts]) };
  if (coverage.kind === 'audio' && ['notRequested', 'partial', 'complete'].includes(record.speech?.status)) {
    coverage.speech = { status: record.speech.status, ...numbers(record.speech, speechCounts) };
  }
  return coverage;
}

function publicEntry(record) {
  const position = ['track', 'timeMs', 'startMs', 'endMs'];
  const location = () => numbers(record, position);
  const format = record.visualMode === 'everyFrame' || record.visualMode === 'sampled' ? record.visualMode : undefined;
  switch (record.type) {
    case 'source': return { type: 'source', schemaVersion: 1, ...numbers(record, ['durationMs', 'speechLimitMs']), visualMode: format };
    case 'frame': return { type: 'frame', ...numbers(record, ['track', 'timeMs', 'frame']),
      ...(Array.isArray(record.objects) ? { observedObjects: record.objects.length } : {}) };
    case 'faceRegions': return { type: 'faceObservation', ...location(), observedRegions: Array.isArray(record.regions) ? record.regions.length : 0 };
    case 'audio': return { type: 'audioWindow', ...location() };
    case 'speechSilence': return { type: 'silenceWindow', ...location() };
    case 'speechProvenance': return { type: 'speechWindow', ...location() };
    case 'text': return { type: 'textObservation', ...location() };
    case 'track': return { type: 'track', ...track(record) };
    case 'summary': return { type: 'summary', status: statuses.includes(record.status) ? record.status : 'unknown',
      ...numbers(record, ['durationMs', 'speechLimitMs']), visualMode: format, tracks: Array.isArray(record.tracks) ? record.tracks.map(track) : [] };
    default: throw new Error('Invalid timeline record');
  }
}

async function* publicRecords(source) {
  let pending = '';
  let header = false;
  let finished = false;
  let size = 0;
  for await (const chunk of source) {
    size += Buffer.byteLength(chunk);
    if (size > sourceLimit) throw new Error('Timeline exceeds the export limit');
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    if (pending.length > maxRecord) throw new Error('Timeline record exceeds the export limit');
    for (const line of lines) {
      if (finished || line.length > maxRecord) throw new Error('Invalid timeline envelope');
      const output = publicEntry(JSON.parse(line));
      if (header ? output.type === 'source' : output.type !== 'source') throw new Error('Invalid timeline source');
      header = true;
      finished = output.type === 'summary';
      yield JSON.stringify(output) + '\n';
    }
  }
  if (pending || !finished) throw new Error('Incomplete timeline');
}

export async function writePublicTimeline(source, destination) {
  await pipeline(createReadStream(source, { encoding: 'utf8' }), publicRecords,
    createWriteStream(destination, { flags: 'wx', mode: 0o600, flush: true }));
}
