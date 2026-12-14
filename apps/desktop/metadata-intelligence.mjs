import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { nativeImage } from 'electron';
import { ffmpeg } from './media-decoder.mjs';
import { recognizePdfPage } from './workflow-ocr.mjs';
import { convertWorkflowPdf } from './workflow-pdf.mjs';
import { captionUnits, compareContent, contentReport, generationEvidence, pcmMetrics, wavForSpeech } from './metadata-intelligence-content.mjs';
import { scanFullVideo } from './metadata-intelligence-video.mjs';
import { detectorDescription, detectorFilter, detectorSide, openDetector, withObjectDetector } from './metadata-objects.mjs';
import { mediaDemuxers } from './metadata-video-media.mjs';

const mediaKinds = new Set(['audio', 'video', 'pdf', 'image']);
const waveformBytes = 45 * 16_000 * 2;
const selectionKey = input => JSON.stringify([input.projectId, input.targetId, input.resultId, input.versionId]);
const fail = (code, message) => ({ ok: false, error: { code, message } });

async function verifiedCopy(source, identity, signal) {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== identity.sourceBytes) return false;
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(source, { signal })) digest.update(chunk);
  return digest.digest('hex') === identity.sha256;
}

export class MetadataIntelligence {
  #services;
  #active;
  #reports = new Map();

  constructor(services) { this.#services = services; }

  clear() {
    this.#active?.controller.abort();
    const cleanup = Promise.all([...this.#reports.values()].map(item => item.work?.close()));
    this.#reports.clear();
    return cleanup;
  }

  cancel(input) {
    if (selectionKey(input) === this.#active?.key) this.#active.controller.abort();
    return { ok: true, value: null };
  }

  progress(input) {
    return { ok: true, value: this.#active?.key === selectionKey(input) ? this.#active.progress : null };
  }

  async timeline(input) {
    const item = this.#reports.get(selectionKey(input));
    if (!item?.timeline) return fail('SEMANTIC_RESULT_REQUIRED', 'Analyze the full video before exporting its timeline.');
    const current = await this.#services.validate(input);
    return current.ok ? { ok: true, value: item.timeline } : current;
  }

  async run(input, upstream) {
    if (this.#active) return fail('SEMANTIC_BUSY', 'Wait for the current Intelligence scan or cancel it.');
    if (!['auto', 'en', 'ru'].includes(input.language) || typeof input.transcribe !== 'boolean') {
      return fail('INVALID_INPUT', 'Choose an Intelligence scan and a transcription language.');
    }
    const labels = input.objectQueries ?? [];
    if (!Array.isArray(labels) || labels.length > 8 || labels.some(label => typeof label !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9 -]{0,79}$/u.test(label.trim()))) {
      return fail('INVALID_INPUT', 'Use up to eight English object descriptions.');
    }
    const objectQueries = [...new Set(labels.map(label => label.trim().toLowerCase()))];
    const fullVideo = input.fullVideo === true;
    const visualMode = input.visualMode ?? 'everyFrame';
    const speechLimitMs = input.speechLimitMs;
    if (fullVideo && !['everyFrame', 'sampled'].includes(visualMode)) {
      return fail('INVALID_INPUT', 'Choose a visual analysis mode.');
    }
    if (speechLimitMs !== undefined && (!fullVideo || !input.transcribe || !Number.isSafeInteger(speechLimitMs)
      || speechLimitMs <= 0 || !Number.isSafeInteger(speechLimitMs * 16))) {
      return fail('INVALID_INPUT', 'Choose a positive speech limit for full video analysis with transcription enabled.');
    }
    const key = selectionKey(input);
    const controller = new AbortController();
    const signals = [controller.signal];
    if (upstream) signals.push(upstream);
    if (!fullVideo) signals.push(AbortSignal.timeout(120_000));
    const signal = AbortSignal.any(signals);
    const job = { key, controller, progress: { phase: 'queued' } };
    this.#active = job;
    let work;
    let timeline;
    let retained = false;
    let release;
    try {
      release = await this.#services.privacyQueue.acquire(input.projectId, { signal, background: upstream !== undefined });
      signal.throwIfAborted();
      job.progress = { phase: 'verify' };
      work = await this.#services.privacyWork.create();
      const directory = work.directory;
      const source = path.join(directory, 'source.bin');
      const prepared = fullVideo ? await this.#services.prepareFull(input, source, signal) : await this.#services.prepare(input, source, signal);
      if (!prepared.ok) return prepared;
      signal.throwIfAborted();
      const { units, signals, embeddedPreview, ...identity } = prepared.value;
      const reviewed = { ...identity, versionId: input.versionId };
      let report;
      if (fullVideo && reviewed.status === 'complete') {
        if (!await verifiedCopy(source, reviewed, signal)) throw new Error('The staged video digest does not match');
        job.progress = { phase: 'probe' };
        timeline = path.join(directory, 'timeline.jsonl');
        report = await scanFullVideo(reviewed, source, directory, timeline, { ...input, visualMode }, signal, this.#services,
          value => { job.progress = value; });
      } else {
        report = await analyzeContent(reviewed, units, signals, source, directory,
          { ...input, objectQueries, embeddedPreview, automatic: upstream !== undefined || input.defaultProfile === true }, signal, this.#services);
      }
      signal.throwIfAborted();
      const current = await this.#services.validate(input);
      if (!current.ok) return current;
      signal.throwIfAborted();
      for (const [otherKey, other] of this.#reports) {
        if (otherKey !== key && other.resultId === input.resultId && other.targetId === input.targetId && other.projectId === input.projectId) {
          const relation = compareContent(report, other.report);
          if (relation) report.signals.push(relation);
        }
      }
      const prior = this.#reports.get(key);
      if (this.#reports.size >= 8 && !prior) {
        const first = this.#reports.keys().next().value;
        await this.#reports.get(first).work?.close();
        this.#reports.delete(first);
      } else await prior?.work?.close();
      signal.throwIfAborted();
      await unlink(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
      signal.throwIfAborted();
      retained = Boolean(timeline && report.timeline?.exportable);
      this.#reports.set(key, { projectId: input.projectId, targetId: input.targetId, resultId: input.resultId, report,
        timeline: retained ? timeline : null, work: retained ? work : undefined });
      return { ok: true, value: report };
    } catch (error) {
      if (controller.signal.aborted || upstream?.aborted) return fail('SEMANTIC_CANCELED', 'Intelligence scan canceled.');
      if (signal.aborted) return fail('SEMANTIC_TIMEOUT', 'The Intelligence scan reached its time limit.');
      if (error.code === 'PRIVACY_QUEUE_FULL') return fail(error.code, error.message);
      return fail('SEMANTIC_FAILED', 'Could not finish the Intelligence scan.');
    } finally {
      if (!retained) await work?.close();
      release?.();
      if (this.#active === job) this.#active = undefined;
    }
  }
}

async function scanPdfContent(report, source, directory, rendererDirectory, runtime, signal) {
  const pageLimit = 128;
  const ocrLimit = 16;
  const coverage = {
    totalKnown: null, visited: 0, textPages: 0, ocrAttempted: 0, ocrComplete: 0, unreadable: 0,
    ocrSkippedLimit: 0, ocrRasterFailed: 0, ocrNoResult: 0, pageLimitSkipped: null, pageReadInterrupted: null,
  };
  let readIssue;
  try {
    await convertWorkflowPdf(rendererDirectory, source, 'txt', pageLimit, async (page, _count, bytes, rasterize) => {
      signal.throwIfAborted();
      coverage.visited++;
      const text = Buffer.from(bytes).toString('utf8').trim();
      if (text) {
        coverage.textPages++;
        for (const [index, line] of text.split(/\r?\n/u).entries()) report.add(line, 'pdfText', { page, line: index + 1 });
        return;
      }
      if (coverage.ocrAttempted === ocrLimit) {
        coverage.ocrSkippedLimit++;
        return;
      }
      coverage.ocrAttempted++;
      let pixels;
      try { pixels = await rasterize(); }
      catch (error) {
        signal.throwIfAborted();
        coverage.ocrRasterFailed++;
        if (error?.code === 'DOCUMENT_RENDER_TIMEOUT') throw error;
        return;
      }
      let detected;
      try {
        detected = await recognizePdfPage(() => pixels, directory, { structured: true, signal, runtime });
      } catch { signal.throwIfAborted(); }
      if (detected?.ocrStatus === 'complete') {
        coverage.ocrComplete++;
        addOcr(report, detected, { page });
      } else coverage.ocrNoResult++;
    }, { prefix: true, timeout: 12_000, signal, onOpen: count => { coverage.totalKnown = count; } });
  } catch (error) {
    signal.throwIfAborted();
    readIssue = error?.code === 'PDF_PASSWORD_REQUIRED' ? 'passwordRequired'
      : error?.code === 'DOCUMENT_RENDER_TIMEOUT' ? 'readTimeout' : 'readFailed';
  }
  coverage.unreadable = coverage.ocrRasterFailed + coverage.ocrNoResult;
  if (coverage.totalKnown !== null) {
    coverage.pageLimitSkipped = Math.max(0, coverage.totalKnown - pageLimit);
    coverage.pageReadInterrupted = Math.min(pageLimit, coverage.totalKnown) - coverage.visited;
  }
  const detail = [
    'Examined ' + coverage.visited + (coverage.totalKnown === null ? '' : ' of ' + coverage.totalKnown) + ' pages.',
    coverage.textPages + ' had selectable text.',
    'OCR completed on ' + coverage.ocrComplete + ' of ' + coverage.ocrAttempted + ' attempts.',
  ];
  if (coverage.ocrSkippedLimit) detail.push(`Skipped OCR on ${coverage.ocrSkippedLimit} pages because the attempt limit (${ocrLimit}) was reached.`);
  if (coverage.ocrRasterFailed) detail.push(`Could not render ${coverage.ocrRasterFailed} pages for OCR.`);
  if (coverage.ocrNoResult) detail.push(`OCR returned no complete result on ${coverage.ocrNoResult} pages.`);
  if (coverage.pageLimitSkipped) detail.push(`Skipped ${coverage.pageLimitSkipped} pages beyond the scan limit (${pageLimit}).`);
  if (readIssue === 'passwordRequired') detail.push('The PDF requires a password.');
  if (readIssue === 'readTimeout') detail.push('The PDF reader reached its time limit.');
  if (readIssue === 'readFailed') detail.push('The PDF reader could not finish.');
  if (coverage.pageReadInterrupted) detail.push(`The reader stopped before examining ${coverage.pageReadInterrupted} pages within the scan limit.`);
  const partial = coverage.pageLimitSkipped || coverage.pageReadInterrupted || coverage.ocrSkippedLimit || coverage.unreadable;
  let status = partial ? 'partial' : 'complete';
  if (readIssue) status = coverage.visited ? 'partial' : 'unreadable';
  if (readIssue === 'passwordRequired') status = 'encrypted';
  return { name: 'PDF pages', status, detail: detail.join(' '), coverage: { ...coverage, ...(readIssue && { readIssue }) } };
}

async function analyzeContent(identity, units, embedded, source, directory, input, signal, services) {
  const report = contentReport(identity);
  const checks = [];
  const signals = [...embedded, ...generationEvidence(embedded)];
  const add = items => { for (const item of items) report.add(item.text, item.method, item.location); };
  const check = (name, status, detail, coverage) => checks.push({ name, status, detail, ...(coverage && { coverage }) });
  const runtime = services.objectRuntime && path.join(services.objectRuntime, 'ocr');
  check('Source', identity.status, identity.status === 'limit'
    ? 'The input exceeds the standard content scan limit for this format.'
    : 'Content is bound to the SHA-256 of the selected file version.');
  if (identity.kind === 'captions') add(captionUnits(units.map(unit => unit.text)));
  else add(units);
  if (mediaKinds.has(identity.kind) && identity.status === 'complete') {
    const staged = input.embeddedPreview
      ? { sha256: input.embeddedPreview[0], sourceBytes: input.embeddedPreview[1] } : identity;
    if (!await verifiedCopy(source, staged, signal)) {
      throw new Error('The prepared input no longer matches its verified digest.');
    }
    if (input.embeddedPreview) check('Embedded image', 'partial', 'OCR and object detection use the RAW file’s embedded preview.');
    if (identity.kind === 'pdf') {
      checks.push(await scanPdfContent(report, source, directory, services.rendererDirectory, runtime, signal));
    }
    if (identity.kind === 'image') {
      let png = await safePng(source);
      if (!png && ffmpeg()) png = await frame(source, directory, 0, signal);
      const recognized = png && await recognizePdfPage(() => png, directory, { structured: true, faces: true, signal, runtime });
      check('Image OCR', recognized?.ocrStatus ?? 'unavailable', 'Local OCR reads the reviewed raster and returns line rectangles.');
      check('Face detection', recognized?.faceStatus ?? 'unavailable', 'Windows face detection reports regions without identifying people.');
      if (recognized) {
        addOcr(report, recognized, {});
        addFaces(signals, recognized, {}, png);
      }
      try {
        const objects = await withObjectDetector(services.objectRuntime, signal, async detector => {
          if (!detector) return null;
          const rgb = await decode(source, directory, ['-map', '0:V:0', '-vf', detectorFilter, '-frames:v', '1',
            '-pix_fmt', 'rgb24', '-c:v', 'rawvideo', '-threads', '1', '-f', 'rawvideo'], detectorSide * detectorSide * 3, signal);
          return rgb ? detector(rgb) : null;
        });
        if (objects) signals.push({ kind: 'objectRegions', ...detectorDescription, confidence: 'inferred', detections: objects });
        check('Object recognition', objects ? 'complete' : 'unavailable', 'Local YOLOX uses the COCO vocabulary and reports scores and boxes.');
      } catch {
        signal.throwIfAborted();
        check('Object recognition', 'unavailable', 'The local detector could not complete the inference.');
      }
      if (input.objectQueries.length) {
        try {
          const detect = vocabulary => withObjectDetector(services.objectRuntime, signal, async detector => {
            if (!detector) return null;
            const size = openDetector.input[0];
            const rgb = await decode(source, directory, ['-map', '0:V:0', '-vf', 'scale=' + size + ':' + size + ':flags=bicubic',
              '-frames:v', '1', '-pix_fmt', 'rgb24', '-c:v', 'rawvideo', '-threads', '1', '-f', 'rawvideo'], size * size * 3, signal);
            return rgb ? detector(rgb) : null;
          }, input.objectQueries, vocabulary);
          const queried = await (services.useVocabulary ? services.useVocabulary(detect) : detect());
          if (queried) signals.push({ kind: 'openObjectRegions', ...openDetector, confidence: 'inferred',
            queries: input.objectQueries, detections: queried });
          check('Requested objects', queried ? 'complete' : 'unavailable', 'Local OWL-ViT searches for the requested English descriptions.');
        } catch {
          signal.throwIfAborted();
          check('Requested objects', 'unavailable', 'The local open-vocabulary detector could not finish.');
        }
      }
    }
    if (identity.kind === 'video' || identity.kind === 'audio') {
      if (!ffmpeg()) {
        check('Media decoder', 'unavailable', 'FFmpeg is required for local analysis of container tracks.');
      } else {
        if (identity.kind === 'video') {
          const subtitles = await decode(source, directory, ['-map', '0:s:0', '-t', '45', '-f', 'webvtt'], 128 * 1024, signal);
          const cues = subtitles && captionUnits(subtitles.toString('utf8').split(/\r?\n/u), 1);
          if (cues?.length) add(cues);
          check('Embedded subtitles', cues?.length ? 'complete' : 'unsupported',
            'Reads the first text subtitle track through 45 seconds. Image-based tracks have no text in this pass.');
          let frames = 0, recognizedFrames = 0;
          for (const timeMs of [0, 1000, 3000]) {
            signal.throwIfAborted();
            const png = await frame(source, directory, timeMs, signal);
            if (!png) continue;
            frames++;
            const detected = await recognizePdfPage(() => png, directory, { structured: true, faces: true, signal, runtime });
            if (!detected) continue;
            if (detected.ocrStatus === 'complete') recognizedFrames++;
            addOcr(report, detected, { timeMs });
            addFaces(signals, detected, { timeMs }, png);
          }
          check('Video frames', recognizedFrames ? 'partial' : 'unavailable',
            'Runs OCR and face detection at up to three requested sample positions near the start of the video.');
          signals.push({ kind: 'frameCoverage', method: 'FFmpeg sample', frames, recognizedFrames });
        }
        const pcm = await decode(source, directory, ['-map', '0:a:0', '-t', '45', '-ac', '1', '-ar', '16000', '-f', 's16le'],
          waveformBytes + 8192, signal);
        const bounded = pcm?.subarray(0, waveformBytes);
        const measured = bounded && pcmMetrics(bounded);
        if (measured) {
          signals.push({ kind: 'audioMeasurements', method: 'PCM sample', ...measured });
          const isBounded = identity.kind === 'video' || measured.endMs >= 45_000;
          check('Audio sample', isBounded ? 'partial' : 'complete', 'Measures up to 45 seconds of the first audio stream.');
          if (input.transcribe) {
            try {
              const speech = await services.transcribe(wavForSpeech(bounded), measured.endMs, input.language, signal);
              if (!speech) check('Speech transcription', 'unreadable', 'The local provider returned invalid text or timestamps.');
              else {
                for (const segment of speech.segments) {
                  report.add(segment.text, 'whisperTranscript', { startMs: segment.startMs, endMs: segment.endMs });
                }
                signals.push({ kind: 'speechProvenance', method: 'whisper.cpp', requestedLanguage: input.language,
                  detectedLanguage: speech.detectedLanguage, responseSha256: speech.responseSha256, endMs: measured.endMs });
                check('Speech transcription', isBounded ? 'partial' : speech.segments.length ? 'complete' : 'empty',
                  `Local Whisper examined a ${(measured.endMs / 1000).toFixed(3)}-second sample of the first audio stream.`);
              }
            } catch {
              signal.throwIfAborted();
              check('Speech transcription', 'unavailable', 'The local whisper.cpp provider could not complete this request.');
            }
          }
        } else check('Audio sample', 'unsupported', 'No decodable first audio stream was available.');
      }
    }
  }
  const output = report.finish();
  return { algorithm: 'forge.metadata.intelligence.v1', ...output, signals, checks: [...checks, ...output.checks] };
}

function addOcr(report, detected, location) {
  if (detected.ocrStatus !== 'complete') return;
  for (const line of detected.lines ?? []) report.add(line.text, detected.method, {
    ...location, language: detected.language || null, ...(validBox(line.box) ? { box: line.box } : {}),
  });
}

function addFaces(signals, detected, location, png) {
  if (detected.faceStatus !== 'complete') return;
  const image = png.length >= 24 ? [png.readUInt32BE(16), png.readUInt32BE(20)] : null;
  const boxes = (detected.faces ?? []).map(face => face.box).filter(validBox);
  signals.push({ kind: 'faceRegions', method: 'Windows face detector', confidence: 'inferred', location, image, boxes });
}

function validBox(box) {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] >= 0 && box[3] >= 0;
}

async function safePng(source) {
  const data = await readFile(source);
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    data.readUInt32BE(16) * data.readUInt32BE(20) <= 8_000_000) {
    const image = nativeImage.createFromBuffer(data);
    if (!image.isEmpty()) {
      const { width, height } = image.getSize();
      return width > 1800 || height > 1800
        ? image.resize(width >= height ? { width: 1800 } : { height: 1800 }).toPNG()
        : image.toPNG();
    }
  }
  return null;
}

async function frame(source, directory, ms, signal) {
  return decode(source, directory, ['-map', '0:V:0', '-vf',
    "scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease",
    '-frames:v', '1', '-c:v', 'png', '-threads', '1', '-f', 'image2pipe'], 8 * 1024 * 1024, signal, ms);
}

async function decode(source, cwd, output, limit, signal, seek = 0) {
  const file = await open(source, 'r');
  try {
    const program = ffmpeg();
    if (!program) return null;
    const { SystemRoot, WINDIR } = process.env;
    const child = spawn(program, ['-hide_banner', '-v', 'error', '-nostdin', '-max_alloc', '134217728', '-filter_threads', '1',
      '-protocol_whitelist', 'fd', '-format_whitelist', mediaDemuxers, '-threads', '2', '-max_pixels', '16777216',
      ...(seek ? ['-ss', String(seek / 1000)] : []), '-i', 'fd:', ...output, 'pipe:1'], {
      stdio: [file.fd, 'pipe', 'ignore'], cwd, windowsHide: true, signal, env: { SystemRoot, WINDIR, TEMP: cwd, TMP: cwd },
    });
    const timer = setTimeout(() => child.kill(), 12_000);
    try {
      const chunks = [];
      let size = 0;
      let overflow = false;
      child.stdout.on('data', chunk => {
        size += chunk.length;
        if (size > limit) { overflow = true; child.kill(); }
        else chunks.push(chunk);
      });
      return await new Promise(resolve => {
        let failed = false;
        child.once('error', () => { failed = true; });
        child.once('close', code => resolve(code === 0 && !failed && !overflow && size ? Buffer.concat(chunks) : null));
      });
    } finally { clearTimeout(timer); }
  } finally { await file.close(); }
}
