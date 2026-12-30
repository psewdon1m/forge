import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ffmpeg, runWorkflowMedia as media } from './media-decoder.mjs';
import { inspectVideo, nvencExecutable, videoDemuxer } from './video-acceleration.mjs';
import { writeWorkflowDocx } from './workflow-docx.mjs';
import { renderLayout } from './workflow-layout.mjs';
import { layoutImage, layoutLinkedKey, layoutLocalKey, layoutMediaFormats } from './layout-media.mjs';
import { displayImageFormats } from './asset-formats.mjs';
import { layoutExportPlan } from './layout-export-config.mjs';
import { layoutArtifactNames, layoutFrames, writeLayoutJob } from './layout-export.mjs';
import { convertWorkflowMarkdown, convertWorkflowPdf, flattenWorkflowPdf, printWorkflowPdf, rebuildPrivacyRaster, schemePage, textPage, withRedactionDocumentSource } from './workflow-pdf.mjs';
import { BatchBudget, documentLimits, verifiedRasterOutputLimits } from './privacy-budget.mjs';
import { officeInput, officeRuntimeDigest } from './privacy-office.mjs';
import { literalDocumentInput, maxLiteralBytes } from './privacy-literal.mjs';
import { staticSvgFormats } from './privacy-svg.mjs';
import { writeExternalArchive } from './workflow-archive.mjs';
import { writeProjectHistory } from './project-history.mjs';
import { includedDocument, revisionPaths, snapshotSources } from './documentation-revision.mjs';

const files = new Set(['FileCollection', 'ImageCollection']);
const itemLimit = 5000;
const photo = ['png', 'jpeg', 'jpg', 'webp', 'tiff', 'tif', 'gif', 'heic', 'avif', 'psd', 'psb', 'exr'];
const video = ['mp4', 'mov', 'mkv', 'webm'];
const audio = ['wav', 'flac', 'mp3', 'aac', 'm4a'];
const text = ['txt', 'md'];
const documentsType = 'forge.documents';
const cinemaType = 'forge.cinema-viewer';
const converterType = 'forge.converter';
const compressorType = 'forge.compressor';
const cleanerType = 'forge.metadata-cleaner';
const redactionType = 'forge.content-redaction';
const datasetType = 'forge.dataset';
const indicatorType = 'forge.indicator';
const terminalType = 'forge.terminal';
const signalDelayType = 'forge.signal-delay';
const editorType = 'forge.simple-editor';
const compressible = new Set(['jpg', 'jpeg', 'png', 'webp', ...video]);
const defaultDocumentaryFolder = '.docs/archive';
const workflowLabel = node => {
  if (node.content.typeId === documentsType && ['Documents', 'Documentary'].includes(node.label)) return 'Documentation';
  if (node.content.typeId === 'forge.layout' && node.label === 'Layout') return 'Framework';
  return node.label;
};
const historyEvents = new Map([
  ['forge.development', 'development'],
  [cinemaType, 'cinema'], [documentsType, 'documentary'], [converterType, 'converter'], [compressorType, 'compressor'], ['forge.saver', 'saver'],
  [cleanerType, 'metadata-cleaner'], [redactionType, 'content-redaction'], [indicatorType, 'indicator'], [terminalType, 'terminal'], [signalDelayType, 'signal-delay'], ['forge.layout', 'layout-export'],
]);
const layoutOperations = {
  layoutRenderFrames: 'Render frames',
  layoutQuickExport: 'Export frames',
  layoutExportJob: 'Run job',
  layoutExportActive: 'Run active jobs',
};

const encoders = {
  jpg: ['-c:v', 'mjpeg'], jpeg: ['-c:v', 'mjpeg'], png: ['-c:v', 'png'], webp: ['-c:v', 'libwebp'],
  tiff: ['-c:v', 'tiff'], tif: ['-c:v', 'tiff'], mp4: ['-c:v', 'libx264', '-c:a', 'aac'],
  mov: ['-c:v', 'libx264', '-c:a', 'aac'], mkv: ['-c:v', 'libx264', '-c:a', 'aac'],
  webm: ['-c:v', 'libvpx-vp9', '-c:a', 'libopus'], wav: ['-c:a', 'pcm_s16le'],
  flac: ['-c:a', 'flac'], mp3: ['-c:a', 'libmp3lame'], aac: ['-c:a', 'aac'], m4a: ['-c:a', 'aac'],
};

function cleanerDocumentInput(format) {
  return format === 'docx' || officeInput(format) || literalDocumentInput(format);
}

const cleanerRasterSequenceFormats = new Set(['png', 'gif', 'webp', 'tiff']);

function cleanerRenderInputLimit(format, verified, rebuildZip, preserveAnimation) {
  if (format === 'pdf') return documentLimits.stagedBytes;
  if (!verified) return 0;
  if (format === 'zip' && rebuildZip) return 64 * 1024 * 1024;
  if (staticSvgFormats.includes(format)) return 8 * 1024 * 1024;
  if (literalDocumentInput(format)) return maxLiteralBytes;
  if (preserveAnimation && cleanerRasterSequenceFormats.has(format) && format !== 'tiff') return 0;
  if (cleanerRasterSequenceFormats.has(format) || cleanerDocumentInput(format)) return 32 * 1024 * 1024;
  return 0;
}

export function conversionTargets(source) {
  if (source === 'pdf') return ['png', 'jpeg', 'txt', 'md', 'docx'];
  if (text.includes(source)) return [...text, 'pdf'].filter(target => target !== source);
  const category = [photo, video, audio].find(formats => formats.includes(source));
  return category?.filter(target => target !== source && Object.hasOwn(encoders, target)) ?? [];
}

function conversionRules(value) {
  const rules = new Map();
  for (const rule of String(value ?? '').split(/\r?\n/)) {
    if (!rule.trim()) continue;
    const match = /^\s*\.?([a-z0-9]+)\s*(?:->|→|=)\s*\.?([a-z0-9]+)\s*$/i.exec(rule);
    if (!match) throw new Error('Use one conversion per line, for example PNG → JPEG.');
    rules.set(match[1].toLowerCase(), match[2].toLowerCase());
  }
  return rules;
}

const signalModes = new Map([
  ['forge.signal-button', 'manual'],
  ['forge.signal-schedule', 'date'],
  ['forge.signal-timer', 'interval'],
]);
const legacySignal = 'forge.signal';
const isSignal = type => type === legacySignal || signalModes.has(type);
const runnable = new Set(['forge.development', cinemaType, documentsType, converterType, compressorType, cleanerType, redactionType, datasetType, 'forge.saver',
  'forge.layout', editorType, terminalType, signalDelayType, legacySignal, ...signalModes.keys()]);
const filenameExt = value => path.extname(value).slice(1).toLowerCase();
const nameOf = value => path.basename(value, path.extname(value));

function workflowError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function rebuildWithinBudget(renderer, source, destination, plan, budget, options) {
  const bytes = await rebuildPrivacyRaster(renderer, source, destination, plan, budget.nextLimit, options);
  if (!budget.charge(bytes)) throw workflowError('LIMIT_EXCEEDED', 'The rendered files exceed the verified output limit.');
}

function requireValue(reply) {
  if (!reply.ok) throw workflowError(reply.error.code, reply.error.message);
  return reply.value;
}

function fileRelayInput(node) {
  const type = node?.content.typeId;
  if (type === 'forge.pool') return 'assets';
  if (type === 'forge.file-type-filter' || type === 'forge.file-extension-filter') return 'files';
}

function limitWork(concurrency) {
  let running = 0;
  const waiting = [];
  return async task => {
    if (running === concurrency) await new Promise(resolve => waiting.push(resolve));
    else running++;
    try { return await task(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

function workflowPlan(start, links, nodes) {
  const signals = new Map();
  const incoming = new Map();
  for (const link of links) {
    const source = link.source.nodeId;
    const target = link.target.nodeId;
    if (!incoming.has(target)) incoming.set(target, []);
    incoming.get(target).push(link);
    if (link.dataType !== 'Signal') continue;
    if (!signals.has(source)) signals.set(source, []);
    signals.get(source).push(link.target);
  }
  const affected = new Set([start]);
  for (const id of affected) for (const target of signals.get(id) ?? []) affected.add(target.nodeId);

  const dependencies = new Map();
  const dependents = new Map();
  const remaining = new Map();
  const order = [];
  for (const id of affected) {
    const upstream = new Set((incoming.get(id) ?? []).map(link => link.source.nodeId));
    // Live file relays read their inputs when a downstream action starts.
    for (const source of upstream) {
      const input = fileRelayInput(nodes.get(source));
      if (!input) continue;
      for (const link of incoming.get(source) ?? []) {
        if (link.target.portId === input) upstream.add(link.source.nodeId);
      }
    }
    const sources = [...upstream].filter(source => affected.has(source));
    dependencies.set(id, sources);
    remaining.set(id, sources.length);
    if (!sources.length) order.push(id);
    for (const source of sources) {
      if (!dependents.has(source)) dependents.set(source, []);
      dependents.get(source).push(id);
    }
  }
  for (const id of order) for (const target of dependents.get(id) ?? []) {
    const count = remaining.get(target) - 1;
    remaining.set(target, count);
    if (!count) order.push(target);
  }
  if (order.length !== affected.size) throw new Error('The signal graph has a cycle.');
  return { order, dependencies, signals };
}

const reservedPart = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

function safePart(value) {
  if (typeof value !== 'string' || !value || value.length > 255 || /[<>:"/\\|?*\x00-\x1f]/.test(value) ||
    /[. ]$/.test(value) || reservedPart.test(value)) {
    throw new Error('Use a valid file or folder name.');
  }
  return value;
}

function revisionFilename(title, date = new Date()) {
  const stem = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 200) || 'Project';
  const pad = value => String(value).padStart(2, '0');
  const day = [pad(date.getDate()), pad(date.getMonth() + 1), date.getFullYear()].join('-');
  const time = [pad(date.getHours()), pad(date.getMinutes())].join('-');
  const instant = pad(date.getSeconds()) + String(date.getMilliseconds()).padStart(3, '0');
  const filename = stem + '_revision_' + day + '_' + time + '_' + instant + '.zip';
  return safePart(reservedPart.test(filename) ? '_' + filename : filename);
}

function archivePaths(input) {
  const entries = new Set();
  const folders = new Set();
  return input.map(item => {
    const segments = item.relativePath.map(safePart);
    for (let index = 1; ; index++) {
      const parts = index === 1 ? segments : [index + '-' + segments[0], ...segments.slice(1)];
      const name = parts.join('/');
      const key = name.toLowerCase();
      const parents = parts.slice(0, -1).map((_, depth) => parts.slice(0, depth + 1).join('/').toLowerCase());
      if (entries.has(key) || folders.has(key) || parents.some(parent => entries.has(parent))) continue;
      entries.add(key);
      for (const parent of parents) folders.add(parent);
      return [name, item.file];
    }
  });
}

async function folderIn(root, segments) {
  if (segments.length > 25) throw new Error('The destination is too deeply nested.');
  let location = await realpath(root);
  for (const segment of segments) {
    const expectedParent = location;
    location = path.join(location, safePart(segment));
    await mkdir(location).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(location);
    const resolved = await realpath(location);
    if (!info.isDirectory() || info.isSymbolicLink() || path.relative(expectedParent, path.dirname(resolved)) !== '') {
      throw new Error('Choose a regular destination folder.');
    }
    location = resolved;
  }
  return location;
}

export function relativeFolder(value, fallback) {
  const folder = String(value || fallback);
  if (folder === 'root' || folder === '.') return [];
  const parts = folder.replace(/^\.[\\/]/, '').split(/[\\/]+/);
  if (parts.length > 25) throw new Error('The destination is too deeply nested.');
  if (['.forge', '.archive', 'assets', '.history'].includes(parts[0].toLowerCase())) throw new Error('Choose a destination outside project internals.');
  return parts.map(safePart);
}

export function saverExportFolder(project, value) {
  const folder = String(value || 'root');
  if (!path.isAbsolute(folder)) return { folder, segments: relativeFolder(folder, 'root') };
  if (process.platform === 'win32') {
    const { root } = path.parse(folder);
    const share = /^[\\/]{2}([^\\/]+)[\\/]([^\\/]+)[\\/]?$/.exec(root);
    if (share) share.slice(1).forEach(safePart);
    else if (!/^[a-z]:[\\/]$/i.test(root)) throw new Error('Use a full drive or network folder path.');
  }
  const absolute = path.resolve(folder);
  const relative = path.relative(project, absolute);
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    const local = relative === 'root' ? './root' : relative.split(path.sep).join('/') || 'root';
    return { folder: local, segments: relativeFolder(local, 'root') };
  }
  const segments = absolute.slice(path.parse(absolute).root.length).split(path.sep).filter(Boolean);
  segments.forEach(safePart);
  return { folder: absolute, external: true };
}

function saverSubfolder(project, baseFolder, subfolder) {
  const destination = saverExportFolder(project, baseFolder);
  if (subfolder === undefined) return destination;
  if (!subfolder.trim()) throw new Error('Enter a subfolder path.');
  const children = subfolder.trim().split(/[\\/]+/).map(safePart);
  if (destination.external) return { ...destination, subfolder: children };
  const relative = './' + [...destination.segments, ...children].join('/');
  return { ...destination, segments: relativeFolder(relative, 'root') };
}

async function openSaverFolder(project, destination) {
  if (!destination.external) return folderIn(project, destination.segments);
  let folder = destination.folder;
  const missing = [];
  for (;;) {
    const existing = await realpath(folder).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) {
      if (!(await stat(existing)).isDirectory()) throw new Error('Choose a destination folder.');
      const segments = [...missing, ...(destination.subfolder ?? [])];
      // Recheck the real destination in case a drive or junction resolves to project internals.
      saverExportFolder(await realpath(project), path.join(existing, ...segments));
      return folderIn(existing, segments);
    }
    const parent = path.dirname(folder);
    if (parent === folder) throw new Error('The destination drive or network share is unavailable.');
    missing.unshift(path.basename(folder));
    folder = parent;
  }
}

async function linkOrCopy(source, destination) {
  try {
    await link(source, destination);
  } catch (error) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }
}

const readText = async file => {
  const handle = await open(file, 'r');
  try {
    if ((await handle.stat()).size > 4 * 1024 * 1024) throw new Error('This text document exceeds 4 MiB.');
    return new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile());
  } finally { await handle.close(); }
};

async function fileDigest(stream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function alreadySaved(file, size, expectedDigest) {
  const missing = error => error.code === 'ENOENT' ? undefined : Promise.reject(error);
  const original = await lstat(file).catch(missing);
  if (!original?.isFile() || original.size !== size) return false;
  const handle = await open(file, 'r').catch(missing);
  if (!handle) return false;
  const unchanged = info => info?.isFile() && info.dev === original.dev && info.ino === original.ino &&
    info.size === size && info.mtimeMs === original.mtimeMs && info.ctimeMs === original.ctimeMs;
  try {
    if (!unchanged(await handle.stat())) return false;
    const existingDigest = await fileDigest(handle.createReadStream({ autoClose: false }));
    return existingDigest === await expectedDigest() && unchanged(await lstat(file).catch(missing));
  } finally { await handle.close(); }
}

function settings(node) {
  return JSON.parse(node.content.payload).config ?? {};
}

function documentationInputs(incoming, sources, graphLinks) {
  const textLinks = incoming.filter(link => link.target.portId === 'files' &&
    link.dataType === 'TextContent' && link.source.portId !== 'url');
  const schemes = new Set();
  const graphInputs = incoming.filter(link => link.dataType === 'GraphData' && ['files', 'scheme'].includes(link.target.portId))
    .map(link => link.source.nodeId);
  const visitedPools = new Set();
  for (let index = 0; index < graphInputs.length; index++) {
    const id = graphInputs[index];
    if (sources.get(id)?.content.typeId !== 'forge.pool') schemes.add(id);
    else if (!visitedPools.has(id)) {
      visitedPools.add(id);
      for (const link of graphLinks) if (link.dataType === 'GraphData' && link.target.nodeId === id && link.target.portId === 'assets') {
        graphInputs.push(link.source.nodeId);
      }
    }
  }
  return { textLinks, schemes };
}

function documentationOrigins(sources, links) {
  const origins = new Map();
  const visited = new Set();
  const visit = id => {
    if (visited.has(id)) return;
    visited.add(id);
    const source = sources.get(id);
    if (source?.content.kind === 'asset') origins.set(source.content.asset.versionId, source.label);
    if (source?.content.typeId === 'forge.pool') {
      for (const link of links) if (link.target.nodeId === id && link.target.portId === 'assets') visit(link.source.nodeId);
    }
  };
  for (const link of links) if (link.target.portId === 'files') visit(link.source.nodeId);
  return origins;
}

function calendarMarks(node) {
  if (node?.content.typeId !== 'forge.calendar') return [];
  return JSON.parse(node.content.payload).entries.filter(entry => entry.scheduleTime);
}

function scheduleDate(config, source, entry) {
  if (!source && !config.scheduleEntryId) return Date.parse(config.date);
  if (!entry) return NaN;
  const date = new Date(entry.date + 'T' + entry.scheduleTime);
  if (!Number.isFinite(date.valueOf())) return NaN;
  const local = new Date(date.valueOf() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16) === entry.date + 'T' + entry.scheduleTime ? date.valueOf() : NaN;
}

function linkedExportFolder(source) {
  if (source?.content.typeId === documentsType) {
    return String(settings(source).folder || defaultDocumentaryFolder);
  }
  if (source?.content.typeId === 'forge.directory') {
    const folder = (JSON.parse(source.content.payload).folder ?? []).join('/');
    return folder === 'root' ? './root' : folder || 'root';
  }
}

export class WorkflowRunner {
  #active = false;
  #activeWork = new Set();
  #activeRun;
  #importReservation;
  #paused = false;
  #request;
  #resolve;
  #report;
  #rendererDirectory;
  #acceleration;
  #diagnose;
  #awaitEditor;
  #renderEditor;
  #privacyWork;
  #privacyQueue;
  #terminal;
  #schedule = new Map();
  #timer;
  #project;
  #saveFiles = limitWork(1);
  #publish = limitWork(1);
  #editorWork = limitWork(4);

  constructor(request, resolve, report, rendererDirectory, acceleration = () => true, diagnose = () => {},
    awaitEditor = async () => {}, renderEditor = async () => {}, privacyWork, privacyQueue, terminal) {
    this.#request = request;
    this.#resolve = resolve;
    this.#report = report;
    this.#rendererDirectory = rendererDirectory;
    this.#acceleration = acceleration;
    this.#diagnose = diagnose;
    this.#awaitEditor = awaitEditor;
    this.#renderEditor = renderEditor;
    this.#privacyWork = privacyWork;
    this.#privacyQueue = privacyQueue;
    this.#terminal = terminal;
  }

  async #acquirePrivacyWork(projectId, background) {
    if (!this.#privacyQueue) return;
    const signal = AbortSignal.timeout(180_000);
    let release;
    try {
      release = await this.#privacyQueue.acquire(projectId, { signal, background });
      signal.throwIfAborted();
      return release;
    } catch (error) {
      release?.();
      if (signal.aborted) throw workflowError('PRIVACY_QUEUE_TIMEOUT', 'The privacy analysis queue reached its waiting time limit.');
      throw error;
    }
  }

  pause() {
    if (this.#active || this.#paused || this.#importReservation) return false;
    this.#paused = true;
    clearTimeout(this.#timer);
    return true;
  }

  resume() {
    this.#paused = false;
    this.#arm();
  }

  async reserveImport() {
    const reservation = { ...Promise.withResolvers(), blocksActiveWork: false };
    this.#importReservation = reservation;
    clearTimeout(this.#timer);
    await this.#activeRun?.importReady.promise;
    reservation.blocksActiveWork = true;
    await Promise.all(this.#activeWork);
    return () => {
      this.#importReservation = undefined;
      reservation.resolve();
      this.#arm();
    };
  }

  async #withActiveWork(task) {
    // Imports wait for work already in progress. Delays hold no reservation while counting down.
    while (this.#importReservation?.blocksActiveWork) await this.#importReservation.promise;
    const completion = Promise.withResolvers();
    this.#activeWork.add(completion.promise);
    try { return await task(); }
    finally {
      this.#activeWork.delete(completion.promise);
      completion.resolve();
    }
  }

  signalSchedules() {
    return Object.fromEntries([...this.#schedule].flatMap(([id, schedule]) =>
      Number.isFinite(schedule.next) ? [[id, schedule.next]] : []));
  }

  observe(projectId, space, links = space?.links ?? []) {
    if (this.#activeRun && this.#activeRun.projectId !== projectId) this.#activeRun.cancel.abort();
    let changed = this.#project !== projectId;
    if (changed) this.#schedule.clear();
    this.#project = projectId;
    if (!projectId || !space) { clearTimeout(this.#timer); return; }
    const signals = space.nodes.filter(node => isSignal(node.content.typeId));
    const scheduleSources = new Map(links.filter(link => link.dataType === 'CalendarSchedules')
      .map(link => [link.target.nodeId, link.source.nodeId]));
    const sourceIds = new Set(scheduleSources.values());
    const calendars = new Map();
    for (const node of space.nodes) {
      if (sourceIds.has(node.id)) calendars.set(node.id, new Map(calendarMarks(node).map(entry => [entry.id, entry])));
    }
    const ids = new Set(signals.map(node => node.id));
    for (const id of this.#schedule.keys()) {
      if (!ids.has(id)) {
        this.#schedule.delete(id);
        changed = true;
      }
    }
    for (const node of signals) {
      const config = settings(node);
      const mode = signalModes.get(node.content.typeId) ?? config.mode;
      const calendar = scheduleSources.get(node.id);
      const entry = calendars.get(calendar)?.get(config.scheduleEntryId);
      const date = mode === 'date' ? scheduleDate(config, calendar, entry) : NaN;
      const minutes = Number(config.minutes);
      const interval = mode === 'interval' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 525600 ? minutes * 60_000 : 0;
      const dueAt = Number.isSafeInteger(config.timerDueAt) && config.timerDueAt > 0 ? config.timerDueAt : undefined;
      const repeat = config.timerMode === 'repeat';
      const previous = this.#schedule.get(node.id);
      const signature = mode === 'interval' ? JSON.stringify([mode, interval, dueAt, repeat])
        : JSON.stringify([mode, config, calendar, date]);
      if (previous?.signature === signature) continue;
      const now = Date.now();
      let next = Infinity;
      if (interval) {
        if (dueAt === undefined) next = now + interval;
        else if (dueAt === previous?.next || dueAt > now) next = dueAt;
        else if (repeat) next = now + interval;
      } else if (mode === 'date' && date > now) next = date;
      const cause = mode === 'interval' ? 'Scheduled interval' : 'Scheduled date';
      this.#schedule.set(node.id, { signature, next, repeatInterval: repeat ? interval : 0, cause });
      changed = true;
    }
    if (changed) this.#report(projectId, undefined, undefined, undefined, this.signalSchedules());
    this.#arm();
  }

  #arm() {
    clearTimeout(this.#timer);
    if (!this.#project || this.#active || this.#paused || this.#importReservation || !this.#resolve(this.#project)) return;
    const next = Math.min(...Array.from(this.#schedule.values(), schedule => schedule.next));
    if (!Number.isFinite(next)) return;
    this.#timer = setTimeout(() => {
      const entry = [...this.#schedule].find(([, schedule]) => schedule.next <= Date.now());
      if (!entry) return this.#arm();
      const [nodeId, schedule] = entry;
      const scheduledAt = schedule.next;
      schedule.next = schedule.repeatInterval ? Date.now() + schedule.repeatInterval : Infinity;
      this.#report(this.#project, undefined, undefined, undefined, this.signalSchedules());
      void this.run(this.#project, nodeId, schedule.cause, scheduledAt);
    }, Math.max(5, Math.min(2147483647, next - Date.now())));
  }

  async run(projectId, nodeId, cause = 'Manual', scheduledAt, editorVersion, layoutExport, expectedRevision, agent, resumePulse) {
    // Retain manual pulses while a script is running, including during the trust prompt.
    const queued = this.#activeRun?.projectId === projectId && this.#terminal?.running && cause === 'Manual';
    while (queued && this.#activeRun?.projectId === projectId) await this.#activeRun.done.promise;
    while (this.#importReservation) await this.#importReservation.promise;
    const root = this.#resolve(projectId);
    if (!root || this.#active || this.#paused) return { ok: false, error: { code: 'PROJECT_BUSY', message: 'Wait for the active workflow or project operation.' } };
    clearTimeout(this.#timer);
    this.#active = true;
    const cancel = new AbortController();
    const revoke = () => cancel.abort();
    agent?.signal?.addEventListener('abort', revoke, { once: true });
    if (agent?.signal?.aborted) revoke();
    const importReady = Promise.withResolvers();
    const done = Promise.withResolvers();
    this.#activeRun = { projectId, cancel, importReady, done };
    const pulse = resumePulse ?? randomUUID();
    const activatedBy = agent ? 'Agent (' + agent.client + ')' : cause === 'Manual' ? 'User' : 'User (scheduled)';
    const record = async (reason, node, status, occurredAt) => {
      try {
        await this.#history(root, reason, node, status, pulse, occurredAt, activatedBy);
      } catch (error) {
        if (node.content.typeId !== 'forge.development') throw error;
        // A committed snapshot must still deliver its signal if the history folder is unavailable.
        await this.aiWorkspace?.(projectId)?.ui.audit?.({
          operation: 'aiHistory', nodeId: node.id, correlationId: pulse, outcome: 'error',
        });
      }
    };
    const startedAt = Date.now();
    const useCore = limitWork(4);
    const request = (command, options) => useCore(async () => {
      if (agent && !agent.authorized()) throw new Error('Agent access ended.');
      if (cancel.signal.aborted || this.#resolve(projectId) !== root) throw new Error('The project changed during the workflow.');
      return requireValue(await this.#request(command, options));
    });
    let success = 0, failed = 0;
    const steps = [];
    let signal = false;
    let editorRender;
    let editorRenderError;
    try {
      const initial = await this.#withActiveWork(() => request({ kind: 'view', renderEditorOutputs: false }));
      if (expectedRevision !== undefined && initial.revision !== expectedRevision) {
        throw new Error('The project changed. Read the graph and confirm the run again.');
      }
      const start = initial.space.nodes.find(node => node.id === nodeId && runnable.has(node.content.typeId));
      if (!start) throw new Error('Choose a workflow object in the open project.');
      if (start.content.typeId === 'forge.development' && !this.aiWorkspace?.(projectId)?.pendingPulse(nodeId, resumePulse)) throw new Error('Development needs an incoming signal.');
      if (start.content.typeId === terminalType) throw new Error('Connect an incoming signal to Terminal.');
      if (start.content.typeId === signalDelayType) throw new Error('Connect an incoming signal to Signal Delay.');
      if (layoutExport && start.content.typeId !== 'forge.layout') throw new Error('Choose a Framework node.');
      const links = initial.resolvedLinks ?? initial.space.links ?? [];
      let calendarCompletion;
      if (cause === 'Scheduled date') {
        const config = settings(start);
        const source = links.find(link => link.dataType === 'CalendarSchedules' && link.target.nodeId === nodeId)?.source.nodeId;
        const calendar = source && initial.space.nodes.find(node => node.id === source);
        const mark = calendarMarks(calendar).find(entry => entry.id === config.scheduleEntryId);
        if (scheduleDate(config, source, mark) !== scheduledAt) {
          this.observe(projectId, initial.space, links);
          return { ok: true, value: { view: initial, pulse, success, failed } };
        }
        if (source && mark) {
          calendarCompletion = { kind: 'completeCalendarSchedule', id: source, entryId: mark.id, date: mark.date, time: mark.scheduleTime };
        }
      }
      signal = isSignal(start.content.typeId);
      if (signal) this.#report(projectId, nodeId, { state: 'running', pulse });
      const mode = signalModes.get(start.content.typeId) ??
        (start.content.typeId === legacySignal ? settings(start).mode ?? 'manual' : undefined);
      const timer = cause === 'Scheduled interval';
      const repeating = timer && settings(start).timerMode === 'repeat';
      const reason = timer ? (repeating ? 'Repeating timer' : 'One-shot timer') + ' · ' + workflowLabel(start)
        : cause !== 'Manual' || mode === 'manual' ? cause + ' · ' + workflowLabel(start) : cause;
      const trigger = agent ? 'agent' : cause === 'Scheduled date' ? 'scheduled-date' : timer ? (repeating ? 'timer-repeat' : 'timer-once')
        : mode === 'manual' ? 'signal-button' : 'manual';
      const nodes = new Map(initial.space.nodes.map(node => [node.id, node]));
      const ai = this.aiWorkspace?.(projectId);
      const activeLinks = links.filter(link => link.dataType !== 'Signal' ||
        [link.source.nodeId, link.target.nodeId].every(id => nodes.get(id)?.content.typeId !== 'forge.development' || ai?.snapshot(id)));
      const { order, dependencies, signals } = workflowPlan(nodeId, layoutExport?.mode === 'quick' ? [] : activeLinks, nodes);
      const arrivals = new Map();
      const runAction = limitWork(8);
      const recordIndicators = limitWork(8);
      const dispatch = sourceId => {
        if (timer && sourceId === nodeId) {
          this.#diagnose({ projectId, nodeId, type: 'forge.signal-timer', pulse, trigger });
        }
        const ports = signals.get(sourceId);
        if (!ports?.length) return;
        const signalAt = Date.now();
        const targets = ports.map(port => {
          arrivals.set(port.nodeId, signalAt);
          return { ...port, indicator: nodes.get(port.nodeId)?.content.typeId === indicatorType };
        });
        this.#report(projectId, undefined, undefined, undefined, undefined, { sourceId, pulse, signalAt, targets });
      };
      const runNode = async id => {
        if (cancel.signal.aborted) return false;
        const node = nodes.get(id);
        const signalAt = arrivals.get(id);
        if (node?.content.typeId === indicatorType) {
          const started = performance.now();
          let errorCode;
          try {
            await recordIndicators(() => record(reason, node, 'Success', signalAt));
          } catch {
            errorCode = 'PROJECT_HISTORY_WRITE_FAILED';
          }
          this.#diagnose({ projectId, nodeId: id, type: indicatorType, pulse, trigger,
            duration: performance.now() - started, errorCode });
          return true;
        }
        if (!node || !runnable.has(node.content.typeId)) return false;
        if (isSignal(node.content.typeId)) return true;
        const progressKind = node.content.typeId === converterType ? 'conversion'
          : node.content.typeId === documentsType ? 'revision'
          : node.content.typeId === compressorType ? 'compression'
          : node.content.typeId === cleanerType ? 'cleaning'
          : node.content.typeId === redactionType ? 'redaction' : undefined;
        let terminal;
        let progress = progressKind && { phase: 'preparing', startedAt: Date.now() };
        let lastProgress = performance.now();
        const report = (state, detail) => {
          if (expectedRevision !== undefined && state !== 'running') steps.push({ nodeId: node.id, state, detail, ...(terminal && { terminal }) });
          this.#report(projectId, node.id, { state, pulse, signalAt, detail,
          ...(terminal && { terminal: state === 'running' ? terminal : { ...terminal, finishedAt: Date.now() } }),
          ...(progress && { [progressKind]: state === 'running' ? progress : { ...progress, finishedAt: Date.now() } }),
          });
        };
        const updateProgress = progress && (update => {
          const phaseChanged = update.phase && update.phase !== progress.phase;
          progress = { ...progress, ...update };
          const now = performance.now();
          if (phaseChanged || now - lastProgress >= 250) {
            lastProgress = now;
            report('running');
          }
        });
        const started = performance.now();
        let cleaning;
        if (node.content.typeId === cleanerType) {
          const config = settings(node);
          cleaning = { mode: config.mode ?? (config.cleanerOptionsSchemaVersion === undefined ? 'balance' : undefined) };
        }
        const layoutRequest = id === start.id ? layoutExport : undefined;
        let layoutRun;
        if (node.content.typeId === 'forge.layout') {
          const mode = layoutRequest?.mode ?? (settings(node).layoutJobs === undefined ? 'svg' : 'jobs');
          const operation = mode === 'svg' ? 'layoutRenderFrames' : mode === 'quick' ? 'layoutQuickExport'
            : layoutRequest?.jobId ? 'layoutExportJob' : 'layoutExportActive';
          layoutRun = { request: layoutRequest, operation };
        }
        const historyReason = layoutRun ? reason + ' · ' + layoutOperations[layoutRun.operation] : reason;
        const diagnose = errorCode => this.#diagnose({ projectId, nodeId: node.id, type: node.content.typeId, pulse, trigger,
          duration: performance.now() - started, errorCode, cleaning, layoutRun: layoutRun && {
            operation: layoutRun.operation, completed: layoutRun.completed, failed: layoutRun.failed,
          } });
        const editor = node.content.typeId === editorType;
        const startEditor = editor && id === start.id;
        const renderContext = { pulse, trigger, signalAt, startedAt, requestedBy: startEditor ? 'manual' : 'signal', background: cause !== 'Manual' };
        if (!editor) report('running');
        let releasePrivacyWork;
        try {
          const type = node.content.typeId;
          let detail;
          if (this.#privacyQueue && ([cleanerType, redactionType].includes(type)
            || (type === 'forge.saver' && settings(node).requireVerification === true))) {
            report('running', 'Waiting for the privacy analysis queue.');
            releasePrivacyWork = await this.#acquirePrivacyWork(projectId, renderContext.background);
            report('running');
          }
          if (type === 'forge.development') {
            detail = await ai.receive(initial, node, request, pulse, cancel.signal);
          } else if (type === terminalType) {
            const link = links.find(item => item.target.nodeId === id && item.target.portId === 'files');
            terminal = { output: '', startedAt: Date.now() };
            report('running', 'Preparing Python…');
            detail = await this.#terminal.run({
              projectId, nodeId: id, root, signal: cancel.signal, request, link, agentApproval: agent?.authorized,
              ready: () => nodes.get(link.source.nodeId)?.content.typeId === editorType
                ? this.#editorWork(() => this.#awaitEditor(projectId, link.source.nodeId)) : undefined,
              update: (output, exitCode) => {
                terminal = { ...terminal, output, exitCode };
                report('running', 'Running…');
              },
            });
          } else if (node.content.typeId === cleanerType) {
            cleaning = await this.#perform(root, initial, node, request, updateProgress, renderContext, {
              onProgress: ({ bytes, total }) => updateProgress({ phase: 'cleaning', fraction: bytes / total,
                total: total / 100, remainingMs: bytes ? (performance.now() - started) * (total - bytes) / bytes : undefined }),
            });
            if (cleaning.failed) {
              const partial = cleaning.partial ? ` ${cleaning.partial} ZIP archive${cleaning.partial === 1 ? ' is' : 's are'} partial.` : '';
              throw workflowError('CLEAN_PARTIAL', `${cleaning.cleaned} of ${cleaning.total} files cleaned.${partial} Open the connected Dataset for details.`);
            }
            detail = cleaning.cleaned === 1 ? '1 file cleaned' : `${cleaning.cleaned} files cleaned`;
          } else {
            detail = editor
              ? await this.#editorWork(() => this.#renderEditor(projectId, id, startEditor ? editorVersion : undefined, renderContext))
              : await this.#perform(root, initial, node, request, updateProgress, renderContext, undefined, layoutRun);
          }
          if (detail?.skipped) {
            report('done', detail.message);
            diagnose();
            return false;
          }
          if (startEditor) editorRender = detail;
          await record(historyReason, node, 'Success');
          success++;
          if (!editor) report('done', detail);
          diagnose();
          return true;
        } catch (error) {
          failed++;
          let detail = error.message;
          try { await record(historyReason, node, 'Failed · ' + error.message); }
          catch (failure) { detail += ' · ' + failure.message; }
          if (startEditor) editorRenderError = detail;
          if (!editor) report('error', detail);
          diagnose(error.code ?? 'WORKFLOW_FAILED');
          return false;
        } finally {
          releasePrivacyWork?.();
        }
      };
      const delaySignal = async id => {
        const node = nodes.get(id);
        const signalAt = arrivals.get(id);
        const seconds = settings(node).seconds ?? 1;
        const delayUntil = signalAt + seconds * 1000;
        this.#report(projectId, id, { state: 'running', pulse, signalAt, delayUntil });
        importReady.resolve();
        try {
          await wait(Math.max(0, delayUntil - Date.now()), undefined, { ref: false, signal: cancel.signal });
        } catch (error) {
          if (!cancel.signal.aborted) throw error;
          const detail = agent?.signal?.aborted ? 'Agent access ended.' : 'Stopped';
          this.#report(projectId, id, { state: 'error', pulse, signalAt, detail });
          await record(reason, node, 'Failed · ' + detail);
          return false;
        }
        return this.#withActiveWork(async () => {
          if (cancel.signal.aborted || this.#resolve(projectId) !== root) return false;
          let errorCode;
          try {
            await record(reason, node, 'Success');
            success++;
            this.#report(projectId, id, { state: 'done', pulse, signalAt });
          } catch (error) {
            failed++;
            errorCode = 'PROJECT_HISTORY_WRITE_FAILED';
            this.#report(projectId, id, { state: 'error', pulse, signalAt, detail: error.message });
          }
          this.#diagnose({ projectId, nodeId: id, type: signalDelayType, pulse, trigger,
            duration: Math.max(0, Date.now() - signalAt), errorCode });
          return !errorCode;
        });
      };
      const jobs = new Map();
      for (const id of order) {
        const job = Promise.all(dependencies.get(id).map(source => jobs.get(source))).then(async upstream => {
          if (upstream.includes(false) || cancel.signal.aborted) return false;
          const type = nodes.get(id)?.content.typeId;
          const done = type === signalDelayType ? await delaySignal(id)
            : type === indicatorType || isSignal(type) ? await this.#withActiveWork(() => runNode(id))
              : await runAction(() => this.#withActiveWork(() => runNode(id)));
          if (!done || (type === 'forge.development' && !ai.claim(id, pulse))) return false;
          dispatch(id);
          return true;
        });
        jobs.set(id, job);
      }
      const rejected = (await Promise.allSettled(jobs.values())).find(result => result.status === 'rejected');
      if (rejected) throw rejected.reason;
      const final = await this.#withActiveWork(() => !failed && calendarCompletion
        ? this.#completeCalendarMark(request, calendarCompletion, projectId, pulse)
        : request({ kind: 'view' }));
      this.observe(projectId, final.space, final.resolvedLinks);
      if (signal) this.#report(projectId, nodeId, failed
        ? { state: 'error', pulse, detail: 'One or more workflow actions failed.' } : { state: 'done', pulse });
      this.#report(projectId, undefined, undefined, final);
      return { ok: true, value: { view: final, pulse, success, failed, editorRender, editorRenderError, steps } };
    } catch (error) {
      if (signal) this.#report(projectId, nodeId, { state: 'error', pulse, detail: error.message });
      return { ok: false, error: { code: 'WORKFLOW_FAILED', message: error.message } };
    } finally {
      agent?.signal?.removeEventListener('abort', revoke);
      this.#active = false;
      this.#activeRun = undefined;
      done.resolve();
      importReady.resolve();
      this.#arm();
    }
  }

  async #completeCalendarMark(request, change, projectId, pulse) {
    const started = performance.now();
    const diagnose = (revision, errorCode) => this.#diagnose({
      projectId, nodeId: change.id, type: change.kind, pulse, trigger: 'scheduled-date',
      duration: performance.now() - started, revision, errorCode,
    });
    try {
      for (let attempt = 0; ; attempt++) {
        const view = await request({ kind: 'view', renderEditorOutputs: false });
        const calendar = view.space.nodes.find(node => node.id === change.id);
        const mark = calendarMarks(calendar).find(entry => entry.id === change.entryId);
        if (!mark || mark.done || mark.date !== change.date || mark.scheduleTime !== change.time) break;
        try {
          const { revision } = await request({ kind: 'apply', request: { operationId: pulse, baseRevision: view.revision, change } });
          diagnose(revision);
          break;
        } catch (error) {
          if (error.code !== 'REVISION_CONFLICT' || attempt >= 3) throw error;
        }
      }
    } catch (error) {
      diagnose(undefined, error.code ?? 'CALENDAR_COMPLETION_FAILED');
      throw error;
    }
    return request({ kind: 'view' });
  }

  async #history(root, reason, node, status, pulse, occurredAt, activatedBy) {
    const event = historyEvents.get(node.content.typeId);
    if (event === 'development') {
      return writeProjectHistory(root, { event, reason: 'Signal', label: 'Development · Snapshot',
        result: status === 'Success' ? status : 'Failed', pulse, occurredAt, activatedBy });
    }
    if (event) await writeProjectHistory(root, { event, reason, label: workflowLabel(node), result: status, pulse, occurredAt, activatedBy });
  }

  async #perform(root, initial, node, request, updateProgress, renderContext, cleanerProgress, layoutRun) {
    const type = node.content.typeId;
    if (type === cinemaType) {
      await request({ kind: 'exportCinema', id: node.id });
      return 'Cinema ZIP ready';
    }
    if (type === datasetType) {
      const count = await request({ kind: 'renderDatasetCsv', nodeId: node.id });
      return count === 1 ? '1 CSV ready' : `${count} CSV files ready`;
    }
    const config = settings(node);
    const own = link => link.target.nodeId === node.id;
    const incoming = (initial.resolvedLinks ?? initial.space.links ?? []).filter(own);
    const compressor = type === compressorType;
    const cleaner = type === cleanerType;
    const layout = type === 'forge.layout';
    const layoutJobs = layout ? layoutExportPlan(config, layoutRun.request) : undefined;
    if (layoutJobs?.length === 0) {
      layoutRun.operation = 'layoutExportSkipped';
      return { skipped: true, message: 'No active export jobs.' };
    }
    const documentary = type === documentsType;
    const needsFiles = !layoutJobs || layoutJobs.some(job => job.kind !== 'layout-data');
    const layoutSources = new Set();
    if (layout && needsFiles) {
      const frames = JSON.parse(String(config.canvas ?? '[]'));
      const visit = items => {
        for (const item of items) {
          if (typeof item.source === 'string') layoutSources.add(item.source);
          if (item.children) visit(item.children);
        }
      };
      visit(JSON.parse(String(config.canvasLayers ?? '[]')));
      for (const frame of frames) visit(frame.items);
    }
    const sources = new Map(initial.space.nodes.map(source => [source.id, source]));
    const layoutOwners = new Set([...layoutSources].filter(id => !id.startsWith(layoutLocalKey(''))).map(id => id.split(':')[0]));
    const sourceLinks = needsFiles ? incoming.filter(link => link.target.portId === 'files' &&
      (compressor ? link.dataType === 'FileCollection' : files.has(link.dataType)) &&
      (!layout || layoutOwners.has(link.source.nodeId))) : [];
    const pendingSources = new Set(sourceLinks.map(link => link.source.nodeId));
    for (const id of pendingSources) {
      if (sources.get(id)?.content.typeId === editorType) {
        await this.#editorWork(() => this.#awaitEditor(initial.space.projectId, id,
          type === 'forge.saver' ? { ...renderContext, requestedBy: 'saver', signalAt: undefined } : undefined));
      }
      const relayInput = fileRelayInput(sources.get(id));
      if (relayInput) {
        for (const link of initial.resolvedLinks ?? initial.space.links) {
          if (link.target.nodeId === id && link.target.portId === relayInput) pendingSources.add(link.source.nodeId);
        }
      }
    }

    if (type === redactionType) {
      const started = performance.now();
      const runId = randomUUID();
      const targetId = node.id;
      const { files } = await request({ kind: 'beginDraftRedaction', targetId, runId });
      const documents = files.filter(file => file.paginated);
      let work;
      try {
        if (documents.length) work = await this.#privacyWork.create();
        const pdfs = {};
        const budget = new BatchBudget(verifiedRasterOutputLimits);
        for (const [index, file] of documents.entries()) {
          const scratch = work.directory;
          const binding = { targetId, sourceVersion: file.sourceVersion };
          const destination = path.join(scratch, `redacted-${index}.pdf`);
          const plan = path.join(scratch, `plan-${index}.json`);
          const originalRaster = path.join(scratch, 'original-page.rgb');
          const result = await withRedactionDocumentSource(path.join(scratch, `source-${index}.snapshot`),
            sourceFile => request({ kind: 'stageRedactionDocument', ...binding, destination: sourceFile }), async (sourceFile, { format, sha256, stagedSha256, expectedPages, expectedSheets, rasterSequence, svgViewport }) => {
              const runtimeSha256 = officeInput(format) ? officeRuntimeDigest() : undefined;
              const bytes = await rebuildPrivacyRaster(this.#rendererDirectory, sourceFile, destination, plan, budget.nextLimit, {
                sourceSha256: sha256, format, stagedSha256, expectedPages, expectedSheets, runtimeSha256, rasterSequence, svgViewport,
                preserveAnimation: config.preserveAnimation === true,
                async draftPage(render, pixels, signal) {
                  await writeFile(originalRaster, pixels, { flag: 'wx', mode: 0o600, signal });
                  try {
                    const regions = await request({ kind: 'checkDraftRedactionPage', ...binding, runId, render, originalRaster });
                    updateProgress({ phase: 'redacting', fraction: (index + render.page / render.pageCount) / (2 * documents.length), total: files.length });
                    return regions;
                  } finally { await unlink(originalRaster).catch(() => {}); }
                },
              });
              if (bytes === undefined) return;
              if (!budget.charge(bytes)) throw workflowError('LIMIT_EXCEEDED', 'The rendered files exceed the verified output limit.');
              return { sha256, destination, plan, runtimeSha256 };
            });
          if (result) pdfs[file.sourceVersion] = result;
        }
        const { count } = await request({ kind: 'runRedaction', targetId, operationId: runId, useDrafts: true, pdfs }, {
          onProgress: ({ bytes, total }) => {
            const fraction = documents.length ? 0.5 + 0.5 * bytes / total : bytes / total;
            updateProgress({ phase: 'redacting', fraction, total,
              remainingMs: fraction ? (performance.now() - started) * (1 - fraction) / fraction : undefined });
          },
        });
        return count === 1 ? '1 file redacted and verified' : `${count} files redacted and verified`;
      } catch (error) {
        if (error.code === 'REDACTION_PLAN_OUTDATED') {
          throw workflowError(error.code, 'The source, preview or masks changed. Review the current masks and render again.');
        }
        throw error;
      } finally {
        await request({ kind: 'discardDraftRedaction', targetId, runId }).catch(() => {});
        await work?.close();
      }
    }
    const rules = type === converterType ? conversionRules(config.rules) : undefined;
    if (rules && !sourceLinks.length) throw workflowError('WORKFLOW_INPUT_MISSING', 'Connect a file or Directory first.');
    let saverDestination;
    if (type === 'forge.saver') {
      const pathLink = incoming.find(link => link.target.portId === 'exportPath' && link.dataType === 'ExportPath');
      const linkedFolder = linkedExportFolder(sources.get(pathLink?.source.nodeId));
      if (pathLink && linkedFolder === undefined) {
        throw workflowError('SAVER_PATH_INVALID', 'The linked Export path is unavailable.');
      }
      const overrideFor = pathLink && JSON.stringify([pathLink.id, linkedFolder]);
      const folder = linkedFolder && config.exportPathOverrideFor !== overrideFor ? linkedFolder : config.folder;
      try {
        const subfolder = config.useSubfolder === true ? String(config.subfolder ?? '') : undefined;
        saverDestination = saverSubfolder(root, folder, subfolder);
      } catch (error) {
        throw workflowError('SAVER_PATH_INVALID', error.message);
      }
      if (config.requireVerification === true) {
        return this.#saveFiles(async () => {
          const destination = await openSaverFolder(root, saverDestination);
          const count = await request({ kind: 'publishVerifiedExport', targetId: node.id, baseRevision: initial.revision,
            operationId: randomUUID(), destination });
          return count === 1 ? '1 verified file published' : `${count} verified files published`;
        });
      }
    }
    const privacyWork = cleaner ? await this.#privacyWork.create() : undefined;
    const scratchBase = privacyWork ? undefined : await folderIn(root, ['.forge', 'workflow-work']);
    const scratch = privacyWork?.directory ?? await mkdtemp(path.join(scratchBase, 'run-'));
    try {
      const input = [];
      const snapshot = documentary ? await snapshotSources(scratch, config, request, initial.revision) : [];
      const destination = documentary ? relativeFolder(config.folder, defaultDocumentaryFolder) : [];
      const origins = documentary ? documentationOrigins(sources, initial.resolvedLinks ?? initial.space.links) : undefined;
      const stagedFiles = [];
      const unique = new Set();
      for (const link of sourceLinks) {
        const source = sources.get(link.source.nodeId);
        const layoutKey = file => layoutLinkedKey(link.source.nodeId, file.assetId, source?.content.kind === 'asset');
        let offset = 0, sourceRevision;
        const staged = [];
        do {
          const page = await request({ kind: 'linkedAssets', targetId: node.id, linkId: link.id, sourceRevision, offset, limit: 100 });
          sourceRevision = page.sourceRevision;
          if (page.unavailableCount && !cleaner && !layout) throw new Error('The linked Directory has unavailable files.');
          if (!layout && type !== documentsType && page.total + stagedFiles.length > itemLimit) throw new Error('The source exceeds 5000 files.');
          for (const file of page.items) {
            if (layout && (!layoutMediaFormats.includes(file.format) || !layoutSources.has(layoutKey(file)))) continue;
            if (cleaner) {
              const limit = cleanerRenderInputLimit(file.format, config.cleanerOptionsSchemaVersion === 2,
                config.rebuildZipMembers === true, config.preserveAnimation === true);
              if (!limit || file.bytes > limit) continue;
            }
            if (rules) {
              const extension = filenameExt(file.name);
              if (!rules.has(extension) || rules.get(extension) === extension) continue;
            }
            if (documentary && !includedDocument(file, destination)) continue;
            staged.push(file);
          }
          if (type === documentsType && staged.length + stagedFiles.length > itemLimit) throw new Error('The source exceeds 5000 files.');
          offset = page.nextOffset;
        } while (offset !== null);
        const folder = source?.content.typeId === 'forge.directory' ? JSON.parse(source.content.payload).folder ?? [] : [];
        for (const file of staged) {
          const key = layout ? `${link.source.nodeId}:${file.versionId}` : file.versionId;
          if (unique.has(key)) continue;
          unique.add(key);
          const relativePath = file.relativePath?.slice(documentary ? 0 : folder.length) ?? [file.name];
          const origin = file.relativePath?.join('/') ?? origins?.get(file.versionId) ?? source?.label;
          const name = safePart(relativePath.at(-1));
          stagedFiles.push({ link, sourceRevision, versionId: file.versionId, name, relativePath, origin,
            layoutSource: layout ? layoutKey(file) : undefined,
            format: layout || cleaner ? file.format : undefined });
        }
      }
      if (cleaner) {
        const verified = config.cleanerOptionsSchemaVersion === 2;
        const preparedRasters = {};
        const preparedArchives = {};
        const budget = new BatchBudget(verifiedRasterOutputLimits);
        if (verified && !stagedFiles.length) {
          return await request({ kind: 'runMetadataCleaner', targetId: node.id, operationId: randomUUID() }, cleanerProgress);
        }
        for (const [index, { link, sourceRevision, versionId, format }] of stagedFiles.entries()) {
          const source = path.join(scratch, `source-${index}.snapshot`);
          const destination = path.join(scratch, `rendered-${index}.${staticSvgFormats.includes(format) ? 'png' : 'pdf'}`);
          const plan = verified ? path.join(scratch, `plan-${index}.json`) : undefined;
          try {
            if (format === 'zip') {
              const directory = path.join(scratch, `zip-${index}`);
              await mkdir(directory);
              const snapshot = await request({ kind: 'stageCleanerArchive', targetId: node.id, sourceVersion: versionId, destination: directory });
              const members = {};
              for (const { id, sha256, stagedSha256, format, expectedPages, expectedSheets, svgViewport, rasterSequence } of snapshot.files) {
                const input = path.join(directory, `${id}.snapshot`);
                const destination = path.join(directory, `${id}.${svgViewport ? 'png' : 'pdf'}`);
                const plan = path.join(directory, `${id}.json`);
                try {
                  const runtimeSha256 = officeInput(format) ? officeRuntimeDigest() : undefined;
                  await rebuildWithinBudget(this.#rendererDirectory, input, destination, plan, budget, { format, sourceSha256: sha256, stagedSha256,
                      expectedPages, expectedSheets, runtimeSha256, rasterSequence, forceRasterPdf: rasterSequence, svgViewport });
                  members[id] = { sha256, ...((rasterSequence || cleanerDocumentInput(format)) && { stagedSha256 }), destination, plan };
                } catch (error) {
                  if (error.code === 'SOURCE_CHANGED') throw error;
                  // Core applies the chosen policy to members without a complete render.
                } finally { await unlink(input).catch(() => {}); }
              }
              preparedArchives[versionId] = { sha256: snapshot.sha256, members };
              continue;
            }
            if (staticSvgFormats.includes(format)) {
              await withRedactionDocumentSource(source,
                destination => request({ kind: 'stageCleanerSvg', targetId: node.id, sourceVersion: versionId, destination }),
                async (sourceFile, { sha256, stagedSha256, viewport }) => {
                  await rebuildWithinBudget(this.#rendererDirectory, sourceFile, destination, plan, budget,
                    { format, sourceSha256: sha256, stagedSha256, svgViewport: viewport });
                  preparedRasters[versionId] = { sha256, destination, plan };
                });
              continue;
            }
            if (cleanerRasterSequenceFormats.has(format)) {
              await withRedactionDocumentSource(source,
                destination => request({ kind: 'stageCleanerRasterSequence', targetId: node.id, sourceVersion: versionId, destination }),
                async (sourceFile, snapshot) => {
                  if (!snapshot) return;
                  const { sha256, stagedSha256 } = snapshot;
                  await rebuildWithinBudget(this.#rendererDirectory, sourceFile, destination, plan, budget,
                    { format, sourceSha256: sha256, stagedSha256, rasterSequence: true, forceRasterPdf: true });
                  preparedRasters[versionId] = { sha256, stagedSha256, destination };
                });
              continue;
            }
            if ((verified && format === 'pdf') || cleanerDocumentInput(format)) {
              await withRedactionDocumentSource(source,
                destination => request({ kind: 'stageCleanerDocument', targetId: node.id, sourceVersion: versionId, destination }),
                async (sourceFile, snapshot) => {
                  if (snapshot.alreadyVerified) return;
                  const { sha256, stagedSha256, expectedPages, expectedSheets } = snapshot;
                  const runtimeSha256 = officeInput(format) ? officeRuntimeDigest() : undefined;
                  await rebuildWithinBudget(this.#rendererDirectory, sourceFile, destination, plan, budget,
                    { format, sourceSha256: sha256, stagedSha256, expectedPages, expectedSheets, runtimeSha256 });
                  preparedRasters[versionId] = { sha256, stagedSha256, destination, plan };
                });
              continue;
            }
            await request({ kind: 'exportLinkedWorkflowFile', targetId: node.id, linkId: link.id, sourceRevision, versionId, destination: source });
            if ((await stat(source)).size > budget.remaining) continue;
            const sha256 = await fileDigest(createReadStream(source));
            await flattenWorkflowPdf(this.#rendererDirectory, source, destination);
            const bytes = (await stat(destination)).size;
            if (!budget.charge(bytes)) { await unlink(destination); continue; }
            preparedRasters[versionId] = { sha256, destination };
          } catch (error) {
            if (error.code === 'SOURCE_CHANGED') throw error;
            // Core records each input without a complete render as failed.
          } finally { await unlink(source).catch(() => {}); }
        }
        return await request({ kind: 'runMetadataCleaner', targetId: node.id, operationId: randomUUID(), preparedRasters, preparedArchives },
          { ...cleanerProgress, needsLegacyMetadataRuntime: !verified });
      }
      const { textLinks, schemes } = documentary
        ? documentationInputs(incoming, sources, initial.resolvedLinks ?? initial.space.links)
        : { textLinks: [], schemes: new Set() };
      const resourceCount = stagedFiles.length + textLinks.length + schemes.size + snapshot.length;
      if (documentary && resourceCount > itemLimit) throw new Error('The revision exceeds 5000 files.');
      const archivingFrom = .25, savingFrom = .85, committingAt = .99;
      const knownWorkStarted = performance.now();
      const revisionProgress = documentary && ((phase, fraction) => {
        const remainingMs = fraction > 0 && fraction < 1
          ? (performance.now() - knownWorkStarted) * (1 - fraction) / fraction : undefined;
        updateProgress({ phase, fraction, remainingMs });
      });
      let compressionFraction = 0;
      const compressionProgress = compressor && ((phase, fraction) => {
        if (fraction < compressionFraction) return;
        compressionFraction = fraction;
        const remainingMs = fraction > 0 && fraction < 1 ? (performance.now() - knownWorkStarted) * (1 - fraction) / fraction : undefined;
        updateProgress({ phase, fraction, remainingMs });
      });
      const prepared = count => {
        if (revisionProgress) revisionProgress('preparing', archivingFrom * count / resourceCount);
        if (compressionProgress) compressionProgress('preparing', 0.15 * count / resourceCount);
      };
      if (snapshot.length) prepared(snapshot.length);
      for (const { link, sourceRevision, versionId, name, relativePath, layoutSource, format, origin } of stagedFiles) {
        const displayImage = layout && displayImageFormats.includes(format);
        const destination = path.join(await folderIn(scratch, ['input', String(input.length)]), displayImage ? 'display.png' : name);
        await request({ kind: 'exportLinkedWorkflowFile', targetId: node.id, linkId: link.id, sourceRevision, versionId, destination,
          ...(displayImage && { displayImage: true }) });
        input.push({ file: destination, sourceId: layoutSource ?? link.source.nodeId, name, relativePath, origin,
          format: displayImage ? 'png' : format ?? filenameExt(name) });
        prepared(input.length + snapshot.length);
      }
      if (layout && needsFiles) {
        for (const item of JSON.parse(node.content.payload).layoutImports ?? []) {
          const sourceId = layoutLocalKey(item.assetId);
          if (!layoutSources.has(sourceId)) continue;
          const asset = await request({ kind: 'assetDetails', nodeId: node.id, versionId: item.versionId });
          const displayImage = displayImageFormats.includes(asset.format);
          const file = path.join(await folderIn(scratch, ['input', String(input.length)]), displayImage ? 'display.png' : safePart(asset.name));
          await request({ kind: displayImage ? 'exportViewerAsset' : 'exportAsset', nodeId: node.id, versionId: item.versionId, destination: file });
          input.push({ file, sourceId, name: asset.name, format: displayImage ? 'png' : asset.format });
        }
      }
      if (type === documentsType) {
        for (const link of textLinks) {
          const source = sources.get(link.source.nodeId);
          if (!source) continue;
          const data = await request({ kind: 'linkedText', targetId: node.id, linkId: link.id });
          const name = safePart(source.label.replace(/[<>:"/\\|?*]/g, '_').slice(0, 200) + '.txt');
          const file = path.join(await folderIn(scratch, ['text', String(input.length)]), name);
          await writeFile(file, data.text, { flag: 'wx' });
          input.push({ file, name, relativePath: [name], origin: source.label });
          prepared(input.length + snapshot.length);
        }
      }
      if (!input.length && !rules && !documentary && !layout) {
        throw workflowError('WORKFLOW_INPUT_MISSING', 'Connect a file or Directory first.');
      }
      const resultFile = async (name, index) => path.join(await folderIn(scratch, ['output', String(index)]), safePart(name));
      let outputs = [];
      let archivePath;
      let unreadablePages = 0;
      let exportResult;
      if (type === documentsType) {
        outputs = input;
        for (const scheme of schemes) {
          const source = sources.get(scheme);
          if (source?.content.typeId !== 'forge.scheme') throw new Error('The linked Schematic is unavailable.');
          const name = safePart(source.label.replace(/[<>:"/\\|?*]/g, '_').slice(0, 210) + '.pdf');
          const file = await resultFile(name, outputs.length);
          await printWorkflowPdf(schemePage(JSON.parse(source.content.payload)), file);
          outputs.push({ file, name, relativePath: [name], origin: source.label });
          prepared(outputs.length + snapshot.length);
        }
        if (!outputs.length && !snapshot.length) {
          throw workflowError('WORKFLOW_INPUT_MISSING', 'Connect at least one resource to Assets.');
        }
        const paths = revisionPaths(outputs, snapshot);
        const name = revisionFilename(initial.space.title);
        archivePath = await resultFile(name, outputs.length);
        revisionProgress('archiving', archivingFrom);
        await request({ kind: 'workflowZip', paths, destination: archivePath, level: 6 }, {
          onProgress: ({ bytes, total }) => revisionProgress('archiving', archivingFrom + (savingFrom - archivingFrom) * bytes / total),
        });
        revisionProgress('saving', savingFrom);
      } else if (layout) {
        const decoded = new Map();
        const loadImage = async (item, fullResolution) => {
          const key = fullResolution + ':' + item.file;
          if (decoded.has(key)) return decoded.get(key);
          const folder = await folderIn(scratch, ['rasters', randomUUID()]);
          const image = await layoutImage(item, folder, this.#rendererDirectory, fullResolution);
          decoded.set(key, image);
          return image;
        };
        if (layoutJobs) {
          let outputIndex = 0;
          const failures = [];
          const written = new Set();
          for (const job of layoutJobs) {
            try {
              if (!job.folder) throw new Error('Choose an export folder.');
              const destination = saverExportFolder(root, job.folder);
              const jobFrames = layoutFrames(config, job.frameIds);
              const names = layoutArtifactNames(job, jobFrames).map(safePart);
              const folder = await openSaverFolder(root, destination);
              const keys = names.map(name => {
                const target = path.join(folder, name);
                return process.platform === 'win32' ? target.toLowerCase() : target;
              });
              if (new Set(keys).size !== keys.length || keys.some(key => written.has(key))) {
                throw new Error('Several exports target the same file. Choose different folders or filenames.');
              }
              const files = await writeLayoutJob(job, config, jobFrames, names, input, loadImage,
                name => resultFile(name, outputIndex++), scratch, media);
              await this.#saveFiles(() => this.#save(root, destination, files, '', ''));
              keys.forEach(key => written.add(key));
              outputs.push(...files);
            } catch (error) { failures.push(`${job.name.trim() || 'Export job'} · ${error.message}`); }
          }
          const detail = `${outputs.length} ${outputs.length === 1 ? 'file' : 'files'} exported`;
          exportResult = { detail, failures };
          layoutRun.completed = outputs.length;
          if (layoutRun.request?.mode !== 'quick') layoutRun.failed = failures.length;
          if (!outputs.length) throw workflowError('LAYOUT_EXPORT_FAILED', failures.join(' / ') || 'Nothing to export.');
          if (layoutRun.request?.mode === 'quick') return detail;
        } else {
          const frames = await renderLayout(config, input, loadImage);
          for (const frame of frames) {
            const file = await resultFile(frame.name, outputs.length);
            if (Buffer.byteLength(frame.svg) > 16 * 1024 * 1024) throw new Error('One Framework frame exceeds 16 MiB of SVG.');
            await writeFile(file, frame.svg, { flag: 'wx' });
            outputs.push({ file });
          }
        }
      } else if (type === 'forge.saver') {
        await this.#saveFiles(() => this.#save(root, saverDestination, input, String(config.prefix ?? ''), String(config.suffix ?? '')));
        return;
      } else if (compressor) {
        const levels = { quality: 1, balanced: 6, size: 9 };
        const mode = config.compressionMode ?? (config.name ? 'archive' : 'files');
        if (mode === 'files') {
          const profile = ['quality', 'balanced', 'size'].includes(config.profile) ? config.profile : 'balanced';
          compressionProgress('compressing', 0.15);
          for (const [index, item] of input.entries()) {
            let file = item.file;
            if (compressible.has(item.format)) {
              const target = await resultFile(item.name, index);
              await this.#compressMedia(item, profile, target, scratch, fraction => {
                compressionProgress('compressing', 0.15 + 0.7 * (index + fraction) / input.length);
              });
              const [original, compressed] = await Promise.all([stat(item.file), stat(target)]);
              if (compressed.size && compressed.size < original.size) file = target;
            }
            outputs.push({ file });
            compressionProgress('compressing', 0.15 + 0.7 * (index + 1) / input.length);
          }
        } else if (mode === 'archive') {
          const format = config.archiveFormat ?? 'zip';
          if (!['zip', '7z', 'rar'].includes(format)) throw new Error('Choose ZIP, 7z or RAR.');
          const stem = String(config.name ?? '').trim().replace(/\.(zip|7z|rar)$/i, '') ||
            (input.length === 1 ? nameOf(input[0].name) : 'Archive');
          const name = safePart(stem + '.' + format);
          const destination = await resultFile(name, 0);
          const paths = archivePaths(input);
          const level = levels[config.profile] ?? 6;
          const progress = fraction => compressionProgress('archiving', 0.15 + 0.7 * fraction);
          progress(0);
          if (format === 'zip') {
            await request({ kind: 'workflowZip', paths, destination, level }, { onProgress: ({ bytes, total }) => progress(bytes / total) });
          } else await writeExternalArchive(format, paths, destination, level, scratch, progress);
          outputs = [{ file: destination }];
        } else throw new Error('Choose Individual files or Archive.');
      } else if (rules) {
        const matching = input.filter(item => rules.has(item.format) && rules.get(item.format) !== item.format);
        if (!matching.length) throw workflowError('WORKFLOW_NO_MATCH', 'No files matched the conversion rules.');
        const startedAt = performance.now();
        const total = matching.length;
        updateProgress({ phase: 'converting', fraction: 0 });
        for (const [completed, item] of matching.entries()) {
          const target = rules.get(item.format);
          if (!conversionTargets(item.format).includes(target)) throw new Error('Conversion is unavailable for ' + item.format + ' → ' + target + '.');
          const itemStartedAt = performance.now();
          let itemFraction = 0;
          const onProgress = fraction => {
            if (fraction <= itemFraction) return;
            itemFraction = fraction;
            const elapsed = performance.now() - itemStartedAt;
            const itemTime = elapsed / fraction;
            const average = completed ? (itemStartedAt - startedAt) / completed : itemTime;
            updateProgress({ fraction: (completed + fraction) / total,
              remainingMs: itemTime - elapsed + (total - completed - 1) * average });
          };
          if (item.format === 'pdf' && target === 'md') {
            const file = await resultFile(nameOf(item.name) + '.md', outputs.length);
            unreadablePages += await convertWorkflowMarkdown(this.#rendererDirectory, item.file, file, itemLimit, scratch, onProgress);
            outputs.push({ file });
          } else if (item.format === 'pdf' && target === 'docx') {
            const file = await resultFile(nameOf(item.name) + '.docx', outputs.length);
            const parts = await folderIn(scratch, ['docx', String(completed)]);
            await writeWorkflowDocx(parts, file, request, writePage =>
              convertWorkflowPdf(this.#rendererDirectory, item.file, 'txt', itemLimit, async (page, pageCount, bytes) => {
                await writePage(page, bytes);
                onProgress(page / pageCount);
              }));
            outputs.push({ file });
          } else if (item.format === 'pdf') {
            const pageLimit = itemLimit - outputs.length - (total - completed - 1);
            await convertWorkflowPdf(this.#rendererDirectory, item.file, target, pageLimit, async (page, pageCount, bytes) => {
              const number = String(page).padStart(Math.max(3, String(pageCount).length), '0');
              const suffix = '_page-' + number + '.' + target;
              const stem = nameOf(item.name).slice(0, 255 - suffix.length).replace(/[\uD800-\uDBFF]$/u, '');
              const file = await resultFile(stem + suffix, outputs.length);
              await writeFile(file, bytes, { flag: 'wx' });
              outputs.push({ file });
              onProgress(page / pageCount);
            });
          } else {
            const file = await resultFile(nameOf(item.name) + '.' + target, outputs.length);
            await this.#convert(item, target, file, scratch, onProgress);
            outputs.push({ file });
          }
          const average = (performance.now() - startedAt) / (completed + 1);
          updateProgress({ fraction: (completed + 1) / total, remainingMs: average * (total - completed - 1) });
        }
        updateProgress({ phase: 'finishing', remainingMs: undefined });
      }
      if (compressionProgress) compressionProgress('saving', savingFrom);
      const savingProgress = revisionProgress || compressionProgress;
      await this.#publish(async () => {
        const view = await request({ kind: 'view' });
        if (!view.space.nodes.some(item => item.id === node.id && item.content.payload === node.content.payload)) {
          throw new Error('The workflow settings changed during this run.');
        }
        await request({ kind: 'publishWorkflow', id: node.id, operationId: randomUUID(), baseRevision: view.revision,
          paths: outputs.map(item => item.file), archivePath }, savingProgress ? {
          onProgress: ({ bytes, total }) => savingProgress('saving', savingFrom + (committingAt - savingFrom) * bytes / total),
        } : undefined);
      });
      if (exportResult?.failures.length) throw workflowError('LAYOUT_EXPORT_PARTIAL', `${exportResult.detail} · ${exportResult.failures.join(' / ')}`);
      if (exportResult) return exportResult.detail;
      if (layoutRun) layoutRun.completed = outputs.length;
      if (unreadablePages) return 'Done · ' + unreadablePages + (unreadablePages === 1 ? ' page' : ' pages') + ' without readable text';
    } finally {
      if (privacyWork) await privacyWork.close();
      else {
        const resolved = await realpath(scratch).catch(() => null);
        if (resolved && path.dirname(resolved) === scratchBase && /^run-[\da-z]{6}$/i.test(path.basename(resolved)) && !(await lstat(scratch)).isSymbolicLink()) {
          await rm(resolved, { recursive: true, force: true });
        }
      }
    }
  }

  async #save(root, destination, input, prefix, suffix) {
    if (prefix.length > 100 || suffix.length > 100) throw new Error('Use a shorter filename prefix or suffix.');
    let folder;
    try {
      folder = await openSaverFolder(root, destination);
    } catch (error) {
      throw workflowError('SAVER_DESTINATION_UNAVAILABLE', error.message);
    }
    const changes = [];
    try {
      for (const item of input) {
        const stem = [prefix, nameOf(item.name), suffix].filter(part => part !== '').join('_');
        const filename = safePart(stem + path.extname(item.name));
        const file = path.join(folder, filename);
        const staging = path.join(folder, '.forge-saving-' + randomUUID());
        try {
          await copyFile(item.file, staging, constants.COPYFILE_EXCL);
          try {
            await linkOrCopy(staging, file);
            changes.push({ file });
            continue;
          } catch (error) {
            if (error.code !== 'EEXIST') throw error;
          }
          if (await alreadySaved(file, (await stat(staging)).size, () => fileDigest(createReadStream(staging)))) continue;
          if (!(await lstat(file)).isFile()) throw new Error('Only a regular file can be replaced.');
          const backup = staging + '-previous';
          await linkOrCopy(file, backup);
          try {
            await rename(staging, file);
          } catch (error) {
            await rm(backup, { force: true }).catch(() => {});
            throw error;
          }
          changes.push({ file, backup });
        } finally {
          await rm(staging, { force: true });
        }
      }
    } catch (error) {
      const failures = [];
      for (const { file, backup } of changes.reverse()) {
        try {
          if (backup) await rename(backup, file);
          else await rm(file, { force: true });
        } catch (failure) {
          failures.push(failure);
        }
      }
      if (failures.length) throw new AggregateError([error, ...failures], error.message + ' Some files could not be restored.');
      throw workflowError(error.code === 'ENOSPC' ? 'STORAGE_FULL' : 'SAVER_WRITE_FAILED', error.message);
    }
    await Promise.allSettled(changes.filter(change => change.backup).map(({ backup }) => rm(backup, { force: true })));
  }

  async #convert(item, target, output, cwd, onProgress) {
    if (text.includes(item.format) && [...text, 'pdf'].includes(target)) {
      const source = await readText(item.file);
      if (target === 'pdf') await printWorkflowPdf(textPage(source), output);
      else await writeFile(output, source, { flag: 'wx' });
      return;
    }
    const progress = video.includes(item.format) || audio.includes(item.format) ? onProgress : undefined;
    const options = [...(photo.includes(item.format) ? ['-frames:v', '1', '-an'] : []), ...encoders[target]];
    await this.#encodeMedia(item, options, output, cwd, progress);
  }

  async #compressMedia(item, profile, output, cwd, onProgress) {
    const quality = ['quality', 'balanced', 'size'].indexOf(profile);
    const encoding = item.format === 'jpg' || item.format === 'jpeg' ? ['-q:v', String([2, 5, 10][quality])]
      : item.format === 'png' ? ['-compression_level', String([4, 7, 9][quality])]
      : item.format === 'webp' ? ['-quality', String([92, 82, 67][quality])]
      : ['-crf', String((item.format === 'webm' ? [22, 30, 40] : [18, 24, 32])[quality])];
    const options = [...(photo.includes(item.format) ? ['-frames:v', '1', '-an'] : []), ...encoders[item.format], ...encoding];
    await this.#encodeMedia(item, options, output, cwd, video.includes(item.format) ? onProgress : undefined, profile);
  }

  async #encodeMedia(item, options, output, cwd, progress, profile) {
    const executable = ffmpeg();
    const input = ['-protocol_whitelist', 'file', '-max_pixels', '50000000'];
    const stream = this.#acceleration() && video.includes(item.format) ? await inspectVideo(executable, item, cwd) : undefined;
    let reported = 0;
    const report = progress && (fraction => {
      if (fraction > reported) { reported = fraction; progress(fraction); }
    });
    if (stream && this.#acceleration()) {
      const attempt = async (decoder, encoder, process, requireSmaller = false) => {
        const temporary = path.join(cwd, randomUUID() + path.extname(output));
        try {
          await media([...input, '-f', videoDemuxer(item.format), ...decoder, '-i', item.file, ...encoder, temporary],
            cwd, report, process);
          const result = await stat(temporary);
          if (!result.size || requireSmaller && result.size >= (await stat(item.file)).size) return false;
          await rename(temporary, output);
          return true;
        } catch {
          return false;
        } finally {
          await unlink(temporary).catch(() => {});
        }
      };
      const fullHd = stream.width * stream.height >= 1920 * 1080;
      const h264Output = ['mp4', 'mov', 'mkv'].includes(item.format);
      if ((profile === 'quality' || profile === 'balanced') && h264Output && fullHd &&
          ['h264', 'hevc'].includes(stream.codec_name) && stream.pix_fmt === 'yuv420p' &&
          !['smpte2084', 'arib-std-b67'].includes(stream.color_transfer)) {
        const encoder = await nvencExecutable(executable, cwd);
        if (encoder && this.#acceleration() && await attempt(['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'],
          ['-c:v', 'h264_nvenc', '-preset', 'p6', '-tune', 'hq', '-rc', 'vbr', '-multipass', 'fullres',
            '-b:v', '0', '-cq', profile === 'quality' ? '20' : '29', '-c:a', 'aac'], encoder, true)) return;
      }
      if (this.#acceleration() && stream.codec_name === 'hevc' && fullHd &&
          ['yuv420p', 'yuv420p10le'].includes(stream.pix_fmt) &&
          await attempt(['-hwaccel', 'cuda'], options, executable)) return;
    }
    await media([...input, '-i', item.file, ...options, output], cwd, report, executable);
  }

}
