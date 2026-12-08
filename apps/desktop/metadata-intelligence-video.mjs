import { open } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { nativeImage } from 'electron';
import { blocks, decodeTrack, frameTimestamps, probeVideo } from './metadata-video-media.mjs';
import { captionUnits, contentReport, pcmMetrics, wavForSpeech } from './metadata-intelligence-content.mjs';
import { detectorDescription, detectorFilter, detectorSide, withObjectDetector } from './metadata-objects.mjs';
import { recognizePdfPage } from './workflow-ocr.mjs';

const maxTimelineBytes = 512 * 1024 * 1024;
const timelineStatusReserve = 256 * 1024;
const frameBytes = detectorSide * detectorSide * 3;
const audioWindowBytes = 30 * 16_000 * 2;
const samplesPerMs = 16;
const ocrIntervalMs = 15_000;
const bitmapSubtitles = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']);

export async function scanFullVideo(identity, source, directory, timeline, selection, signal, services, progress) {
  const text = contentReport(identity);
  const media = await probeVideo(source, directory, signal);
  if (!media || !media.tracks.some(track => track.kind === 'video')) {
    const base = text.finish();
    return { algorithm: 'forge.metadata.intelligence.v1', ...base, signals: [], checks: [...base.checks, {
      name: 'Video timeline', status: 'unreadable', detail: 'FFprobe could not read a video stream from the verified copy.',
    }] };
  }
  const file = await open(timeline, 'wx');
  let written = 0;
  async function append(event, status = false) {
    const data = Buffer.from(JSON.stringify(event) + '\n');
    const budget = status ? maxTimelineBytes : maxTimelineBytes - timelineStatusReserve;
    if (written + data.length > budget) throw new Error('Timeline output limit');
    await file.writeFile(data);
    written += data.length;
  }
  let summary;
  const checks = [];
  const signals = [];
  const tracks = [];
  const sampleObjects = [];
  const ocrRuntime = services.objectRuntime && path.join(services.objectRuntime, 'ocr');
  const speechLimitMs = selection.speechLimitMs ?? null;
  const speechBudget = { remainingSamples: speechLimitMs === null ? Infinity : speechLimitMs * samplesPerMs };
  try {
    await append({ type: 'source', versionId: identity.versionId, sha256: identity.sha256, bytes: identity.sourceBytes,
      durationMs: media.durationMs, visualMode: selection.visualMode, detector: detectorDescription,
      ...(selection.transcribe && { speechLimitMs }) });
    const addText = async (value, method, location) => {
      text.add(value, method, location);
      await append({ type: 'text', method, text: value, ...location });
    };
    await withObjectDetector(services.objectRuntime, signal, async detector => {
      checks.push({ name: 'Object recognition', status: detector ? 'complete' : 'unavailable',
        detail: detector ? 'Local YOLOX reports the boxes and scores for its COCO vocabulary.' : 'The local object detector is unavailable.' });
      for (const [order, track] of media.tracks.entries()) {
        signal.throwIfAborted();
        const report = { ...track, status: 'complete', frames: 0, detectionFrames: 0, ocrFrames: 0, audioWindows: 0, transcriptWindows: 0,
          unavailableWindows: 0, cues: 0, lastMs: null };
        const advance = timeMs => {
          report.lastMs = Math.max(report.lastMs ?? 0, timeMs);
          progress({ phase: track.kind, track: track.index, trackNumber: order + 1, tracks: media.tracks.length,
            timeMs: report.lastMs, durationMs: media.durationMs });
        };
        progress({ phase: track.kind, track: track.index, trackNumber: order + 1, tracks: media.tracks.length, timeMs: 0, durationMs: media.durationMs });
        try {
          if (track.kind === 'video') {
            await videoTrack(source, directory, track, report, detector, selection.visualMode, signal, advance, append, addText, sampleObjects, ocrRuntime);
          } else if (track.kind === 'audio') {
            await audioTrack(source, directory, track, report, selection, speechBudget, services.transcribe, signal, advance, append, addText);
          } else if (bitmapSubtitles.has(track.codec)) {
            report.status = 'unsupported';
          } else {
            await subtitleTrack(source, directory, track, report, signal, advance, addText);
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error?.message === 'Timeline output limit') {
            report.status = 'limit';
            tracks.push(report);
            break;
          }
          report.status = 'partial';
        }
        tracks.push(report);
        await append({ type: 'track', ...report }, true);
      }
    });
    const state = tracks.length === media.tracks.length && tracks.every(track => track.status === 'complete') ? 'complete' : 'partial';
    summary = { status: state, durationMs: media.durationMs, visualMode: selection.visualMode, tracks, exportable: true,
      ...(selection.transcribe && { speechLimitMs }) };
    await append({ type: 'summary', ...summary }, true);
    await file.sync();
    checks.push({ name: 'Video timeline', status: state,
      detail: 'Processes every decoded video frame or a two-second sample according to the selected mode, reads all supported audio and text tracks to EOF, and extracts overlay text every 15 seconds.' });
    if (selection.transcribe) checks.push(speechCheck(media.tracks, tracks, speechLimitMs));
    signals.push(...sampleObjects);
  } finally { await file.close(); }
  const base = text.finish();
  return { algorithm: 'forge.metadata.intelligence.v1', ...base, signals, checks: [...checks, ...base.checks], timeline: summary };
}

function speechCheck(expectedTracks, completedTracks, limitMs) {
  const trackCount = expectedTracks.filter(track => track.kind === 'audio').length;
  if (!trackCount) return { name: 'Speech transcription', status: 'notApplicable', detail: 'The video has no audio track.' };
  const reports = completedTracks.filter(track => track.kind === 'audio' && track.speech).map(track => track.speech);
  const sum = field => reports.reduce((total, report) => total + report[field], 0);
  const seconds = milliseconds => (milliseconds / 1000).toFixed(3);
  const complete = reports.length === trackCount && reports.every(report => report.status === 'complete');
  const detail = [`Local Whisper analyzed ${seconds(sum('asrMs'))} s of ${seconds(sum('decodedMs'))} s of decoded audio.`];
  if (sum('silenceMs')) detail.push(`Digital silence accounted for ${seconds(sum('silenceMs'))} s of examined audio.`);
  if (limitMs !== null) detail.push(`The ${seconds(limitMs)} s file limit left ${seconds(sum('skippedLimitMs'))} s of decoded audio outside speech analysis.`);
  if (sum('unavailableMs')) detail.push(`The provider returned no valid result for ${seconds(sum('unavailableMs'))} s.`);
  if (reports.length < trackCount) detail.push(`The scan reached ${reports.length} of ${trackCount} audio tracks.`);
  return { name: 'Speech transcription', status: complete ? 'complete' : 'partial', detail: detail.join(' ') };
}

async function videoTrack(source, directory, track, report, detector, mode, signal, advance, append, addText, preview, runtime) {
  let nextOcr = 0;
  const filters = (mode === 'sampled' ? 'fps=1/2,' : '') + 'showinfo,' + detectorFilter;
  const finished = await decodeTrack(source, directory, track.index, ['-vf', filters, '-fps_mode', 'passthrough',
    '-pix_fmt', 'rgb24', '-c:v', 'rawvideo', '-threads', '1', '-f', 'rawvideo'], signal, async (stdout, stderr) => {
    const timestamp = frameTimestamps(stderr);
    for await (const rgb of blocks(stdout, frameBytes)) {
      signal.throwIfAborted();
      if (rgb.length !== frameBytes) throw new Error('Incomplete decoded frame');
      const stamp = await timestamp();
      if (!stamp || !Number.isSafeInteger(stamp.timeMs)) throw new Error('No decoded timestamp');
      const timeMs = Math.max(0, stamp.timeMs);
      report.frames++;
      advance(timeMs);
      let objects = null;
      if (detector) {
        try {
          objects = await detector(rgb);
          report.detectionFrames++;
        } catch {
          signal.throwIfAborted();
          detector = null;
          report.status = 'partial';
        }
      }
      await append({ type: 'frame', track: track.index, frame: report.frames, timeMs, objects });
      if (objects?.length && preview.length < 12) preview.push({ kind: 'objectRegions', ...detectorDescription,
        confidence: 'inferred', location: { track: track.index, timeMs }, detections: objects });
      if (timeMs >= nextOcr) {
        nextOcr = timeMs + ocrIntervalMs;
        const ocr = await recognizePdfPage(() => pngFromRgb(rgb), directory, { structured: true, faces: true, signal, runtime });
        if (ocr?.ocrStatus === 'complete') {
          report.ocrFrames++;
          for (const line of ocr.lines ?? []) {
            await addText(line.text, ocr.method, { track: track.index, timeMs, box: line.box, language: ocr.language || null });
          }
        }
        if (ocr?.faces?.length) await append({ type: 'faceRegions', track: track.index, timeMs, regions: ocr.faces });
      }
    }
  }, { showInfo: true });
  if (!finished.success || !report.frames || report.frames !== report.detectionFrames || !report.ocrFrames) report.status = 'partial';
}

function pngFromRgb(rgb) {
  const bitmap = Buffer.allocUnsafe(detectorSide * detectorSide * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    bitmap[j] = rgb[i + 2];
    bitmap[j + 1] = rgb[i + 1];
    bitmap[j + 2] = rgb[i];
    bitmap[j + 3] = 255;
  }
  return nativeImage.createFromBitmap(bitmap, { width: detectorSide, height: detectorSide }).toPNG();
}

async function audioTrack(source, directory, track, report, selection, budget, transcribe, signal, advance, append, addText) {
  let samples = 0;
  let limited = false;
  const coverage = { status: selection.transcribe ? 'partial' : 'notRequested',
    decodedMs: 0, asrMs: 0, silenceMs: 0, unavailableMs: 0, skippedLimitMs: 0 };
  report.speech = coverage;
  const finished = await decodeTrack(source, directory, track.index, ['-vn', '-sn', '-ac', '1', '-ar', '16000',
    '-af', 'aresample=16000:async=1:first_pts=0', '-f', 's16le'], signal, async (stdout, stderr) => {
    stderr.resume();
    for await (const pcm of blocks(stdout, audioWindowBytes)) {
      signal.throwIfAborted();
      if (pcm.length % 2 !== 0) throw new Error('Incomplete PCM sample');
      const metrics = pcmMetrics(pcm);
      if (!metrics) continue;
      const blockStart = samples;
      const blockSamples = pcm.length / 2;
      const startMs = Math.round(blockStart / samplesPerMs);
      samples += blockSamples;
      const endMs = Math.round(samples / samplesPerMs);
      coverage.decodedMs = endMs;
      report.audioWindows++;
      await append({ type: 'audio', track: track.index, ...metrics, startMs, endMs });
      advance(endMs);
      if (!selection.transcribe) continue;
      const coveredSamples = Math.min(blockSamples, budget.remainingSamples);
      budget.remainingSamples -= coveredSamples;
      limited ||= coveredSamples < blockSamples;
      const speechEndMs = Math.round((blockStart + coveredSamples) / samplesPerMs);
      coverage.skippedLimitMs += endMs - speechEndMs;
      if (!coveredSamples) continue;
      const covered = pcm.subarray(0, coveredSamples * 2);
      const durationMs = speechEndMs - startMs;
      const silent = coveredSamples === blockSamples ? metrics.peakDbfs === null : !covered.some(byte => byte !== 0);
      if (silent) {
        report.transcriptWindows++;
        coverage.silenceMs += durationMs;
        await append({ type: 'speechSilence', track: track.index, startMs, endMs: speechEndMs });
        continue;
      }
      let speech;
      try {
        const providerSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
        speech = await transcribe(wavForSpeech(covered), durationMs, selection.language, providerSignal);
      } catch { signal.throwIfAborted(); }
      if (!speech) {
        report.unavailableWindows++;
        coverage.unavailableMs += durationMs;
        continue;
      }
      report.transcriptWindows++;
      coverage.asrMs += durationMs;
      for (const unit of speech.segments) {
        await addText(unit.text, 'whisperTranscript', { track: track.index, startMs: startMs + unit.startMs, endMs: startMs + unit.endMs });
      }
      await append({ type: 'speechProvenance', track: track.index, startMs, endMs: speechEndMs, language: speech.detectedLanguage,
        responseSha256: speech.responseSha256 });
    }
  });
  const partial = !finished.success || !report.audioWindows || report.unavailableWindows || limited;
  if (partial) report.status = 'partial';
  if (selection.transcribe && !partial) coverage.status = 'complete';
}

async function subtitleTrack(source, directory, track, report, signal, advance, addText) {
  const finished = await decodeTrack(source, directory, track.index, ['-vn', '-an', '-f', 'webvtt'], signal, async (stdout, stderr) => {
    stderr.resume();
    const decoder = new StringDecoder('utf8');
    let buffered = '';
    async function take(block) {
      for (const cue of captionUnits(block.split(/\r?\n/u), track.index)) {
        report.cues++;
        advance(cue.location.endMs);
        await addText(cue.text, cue.method, cue.location);
      }
    }
    for await (const chunk of stdout) {
      signal.throwIfAborted();
      buffered += decoder.write(chunk);
      const parts = buffered.split(/\r?\n\r?\n/u);
      buffered = parts.pop();
      if (buffered.length > 128 * 1024) throw new Error('Subtitle record limit');
      for (const part of parts) await take(part);
    }
    await take(buffered + decoder.end());
  });
  if (!finished.success) report.status = 'partial';
}
