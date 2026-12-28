import { copyFile, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { CoreBusyError } from './core-client.mjs';
import { editorMedia, renderEditorMedia, sameTimelineRender } from './live-editor-media.mjs';
import { visualEffects } from './live-editor-visuals.mjs';
import { runWorkflowMedia } from './media-decoder.mjs';
import { docxPreviewLimit } from './docx-thumbnail.mjs';

const tables = new Set(['csv', 'tsv', 'xlsx']);
const video = new Set(['mp4', 'mov', 'mkv', 'webm']);
const photo = new Set(['jpeg', 'png', 'webp', 'tiff']);
const presetKeys = new Set([
  'exposure', 'contrast', 'saturation', 'temperature', 'tint', 'decay', 'highlights', 'shadows', 'highlightColor',
  'shadowColor', 'flipX', 'flipY', 'vignette', 'vignetteDarkness', 'vignetteCoverage', 'sharpen', 'grain',
  'grainThreshold', 'grainSize', 'grainColored', 'volume', 'blur', 'distortion', 'squeeze', 'curvatureX', 'curvatureY',
  'letterbox', 'letterboxTop', 'letterboxBottom', 'letterboxColor', 'pillarbox', 'pillarboxLeft', 'pillarboxRight', 'pillarboxColor',
]);
function mediaPreset(kind, recipe) {
  const kept = Object.fromEntries(Object.entries(recipe ?? {}).filter(([key]) => presetKeys.has(key)));
  try { visualEffects(kept); } catch { return; }
  if ([kept.flipX, kept.flipY].some(value => value !== undefined && typeof value !== 'boolean')) return;
  if (kept.volume !== undefined && (!Number.isFinite(kept.volume) || kept.volume < 0 || kept.volume > 2)) return;
  return { kind, recipe: kept };
}

const succeeded = value => ({ ok: true, value });
const failed = (code, message) => ({ ok: false, error: { code, message } });
const superseded = () => failed('SOURCE_CHANGED', 'The Editor source or draft changed.');
const isDraftObject = value => value && typeof value === 'object' && !Array.isArray(value);
const isMediaDraft = recipe => isDraftObject(recipe) && (recipe.clips === undefined ||
  Array.isArray(recipe.clips) && recipe.clips.length <= 96 && recipe.clips.every(isDraftObject));

export class LiveEditors {
  #editors = new Map();
  #draftWrites = new Map();
  #generation = 0;
  #core;
  #copy;
  #open;
  #changed;
  #acceleration;
  #renderStatus;
  #renderDiagnostic;

  constructor(request, copy, assetOpen, changed, acceleration = () => false, renderStatus = () => {}, renderDiagnostic = () => {}) {
    this.#core = request;
    this.#copy = copy;
    this.#open = assetOpen;
    this.#changed = changed;
    this.#acceleration = acceleration;
    this.#renderStatus = renderStatus;
    this.#renderDiagnostic = renderDiagnostic;
  }

  #key({ projectId, nodeId }) { return projectId + ':' + nodeId; }

  #saveDraft(input, recipe) {
    const key = this.#key(input);
    const write = async () => {
      try {
        const result = await this.#core(input, { kind: 'saveLiveEditorDraft', id: input.nodeId,
          version: input.versionId, recipe }, { interactive: true });
        if (result.ok || ['SOURCE_CHANGED', 'PROJECT_CHANGED', 'PROJECT_BUSY', 'CORE_BUSY'].includes(result.error.code)) return result;
      } catch (error) {
        if (error instanceof CoreBusyError) return failed('CORE_BUSY', error.message);
      }
      return failed('EDITOR_DRAFT_SAVE', 'Could not save the Editor adjustments to this project.');
    };
    const previous = this.#draftWrites.get(key);
    const pending = previous ? previous.then(write, write) : write();
    this.#draftWrites.set(key, pending);
    const finish = () => { if (this.#draftWrites.get(key) === pending) this.#draftWrites.delete(key); };
    void pending.then(finish, finish);
    return pending;
  }

  async flushDrafts() {
    await Promise.allSettled(this.#draftWrites.values());
  }

  #releasePreview(entry) {
    if (!entry.preview) return;
    return video.has(entry.asset.format) ? this.#open.releaseVideo(entry.preview) : this.#open.releaseImage(entry.preview);
  }

  async #discard(entry) {
    entry.token?.abort();
    entry.documentWork?.resolve();
    entry.documentWork = undefined;
    await entry.pending?.catch(() => {});
    const source = await entry.mediaSource?.catch(() => undefined);
    if (source?.ok) await this.#open.discard(source.value.directory);
    await this.#releasePreview(entry);
    if (entry.output) await this.#open.discard(entry.output.directory);
  }

  async clear() {
    this.#generation++;
    const entries = [...this.#editors.values()];
    this.#editors.clear();
    await Promise.all(entries.map(entry => this.#discard(entry)));
  }

  invalidateSources(projectId, nodes) {
    for (const [key, entry] of this.#editors) {
      if (key.startsWith(projectId + ':') && nodes.has(entry.sourceId)) {
        this.#editors.delete(key);
        void this.#discard(entry);
      }
    }
  }

  clipboardPreset(projectId, nodeId) {
    const entry = this.#editors.get(this.#key({ projectId, nodeId }));
    if (!entry?.recipe) return;
    const { recipe, selectedClip, asset: { format } } = entry;
    if (photo.has(format)) return mediaPreset('photo', recipe);
    if (!video.has(format)) return;
    if (!recipe.clips?.length) return mediaPreset('video', recipe);
    const selected = recipe.clips[selectedClip] ?? recipe.clips.find(clip => !clip.videoHidden) ?? recipe.clips[0];
    const adjustments = selected.adjustments ?? recipe;
    return mediaPreset('video', { ...adjustments, ...(selected.audio && selected.audio.volume !== undefined
      ? { volume: selected.audio.volume } : {}) });
  }

  async #source(input) {
    const generation = this.#generation;
    const result = await this.#core(input, { kind: 'liveEditorInput', id: input.nodeId });
    if (generation !== this.#generation) return superseded();
    if (!result.ok) return result;
    if (result.value.asset.versionId !== input.versionId) return superseded();
    const key = this.#key(input);
    let entry = this.#editors.get(key);
    if (entry?.asset.versionId !== input.versionId) {
      if (entry) void this.#discard(entry);
      const { asset, nodeId } = result.value;
      const preset = result.value.preset && mediaPreset(video.has(asset.format) ? 'video' : 'photo', result.value.preset)?.recipe;
      const recipe = isMediaDraft(result.value.recipe) ? result.value.recipe : preset;
      entry = { asset, sourceId: nodeId, recipe };
      this.#editors.set(key, entry);
      if (asset.format === 'py' && typeof result.value.recipe?.python === 'string') {
        const restored = await this.#publishOutput({ ...input, change: { kind: 'text', text: result.value.recipe.python } }, entry);
        if (!restored.ok) return restored;
      }
      // Rebuild the temporary photo output from the saved adjustments.
      if (photo.has(asset.format) && recipe && Object.keys(recipe).length) {
        void this.#publishOutput({ ...input, change: { kind: 'media', recipe } }, entry);
      }
    }
    return succeeded(entry);
  }

  #inputCopy(input, entry) {
    const { asset, sourceId } = entry;
    return this.#copy(input.projectId, asset.format, destination =>
      this.#core(input, { kind: 'exportAsset', nodeId: sourceId, versionId: asset.versionId, destination }));
  }

  async open(input) {
    const result = await this.#source(input);
    if (!result.ok) return result;
    const entry = result.value;
    const { asset, sourceId } = entry;
    const state = { asset, sourceId, recipe: entry.recipe, preview: entry.preview, photoRecipe: entry.photoRecipe };
    if (asset.format === 'py' && (entry.outputAsset ?? asset).bytes > 256 * 1024) {
      return failed('EDITOR_RENDER', 'Python editing supports up to 256 KiB.');
    }
    if (entry.outputAsset?.bytes === 0) return succeeded({ ...state, text: '' });
    if (editorMedia(asset.format)) return succeeded(state);
    if (tables.has(asset.format) && entry.workbook) return succeeded({ ...state, workbook: entry.workbook });
    const copy = entry.output
      ? await this.#copy(input.projectId, asset.format, async destination => {
        await copyFile(entry.output.file, destination);
        return succeeded();
      })
      : await this.#inputCopy(input, entry);
    if (!copy.ok) return copy;
    if (tables.has(asset.format)) {
      try {
        const reply = await this.#core(input, { kind: 'liveEditorTable', id: input.nodeId,
          version: input.versionId, file: copy.value.file });
        if (!reply.ok) return reply;
        entry.workbook = reply.value;
        return succeeded({ ...state, workbook: entry.workbook });
      } finally { await this.#open.discard(copy.value.directory); }
    }
    try {
      const src = await this.#open.presentViewerMedia(copy.value, 'application/octet-stream', input.nodeId);
      return succeeded({ ...state, src });
    } catch (error) {
      await this.#open.discard(copy.value.directory);
      throw error;
    }
  }

  async scopeOutput(input) {
    const result = await this.#source(input);
    if (!result.ok) return result;
    const entry = result.value;
    if (!editorMedia(entry.asset.format)) return failed('INVALID_INPUT', 'Connect an image or video to Editor.');
    if (!video.has(entry.asset.format)) {
      let pending = entry.pending;
      while (pending) {
        const output = await pending;
        if (pending === entry.pending) {
          if (!output.ok) return output;
          break;
        }
        pending = entry.pending;
      }
    }
    if (this.#editors.get(this.#key(input)) !== entry) return superseded();
    return succeeded(entry.outputAsset ?? entry.asset);
  }

  async cardVideo(input) {
    const result = await this.#source(input);
    if (!result.ok) return result;
    const entry = result.value;
    if (!video.has(entry.asset.format)) return failed('INVALID_INPUT', 'Choose a supported video.');
    const output = entry.output;
    if (!output) return succeeded(null);
    await entry.presentation;
    if (entry.output !== output || this.#editors.get(this.#key(input)) !== entry) return superseded();
    if (entry.preview) return succeeded({ kind: 'video', src: entry.preview });
    const excerpt = await this.#core(input, { kind: 'liveEditorExcerpt', id: input.nodeId, version: input.versionId });
    return excerpt.ok && excerpt.value === null
      ? failed('PREVIEW_UNAVAILABLE', 'Could not preview the edited video.') : excerpt;
  }

  async cardPhoto(input) {
    const result = await this.#source(input);
    if (!result.ok) return result;
    const entry = result.value;
    await entry.pending;
    const output = entry.output;
    if (!output || !editorMedia(entry.asset.format) || video.has(entry.asset.format)) return succeeded(null);
    await entry.presentation;
    if (entry.output !== output || this.#editors.get(this.#key(input)) !== entry) return superseded();
    if (entry.preview) return succeeded({ kind: 'image', src: entry.preview });
    return entry.outputAsset?.versionId === input.versionId ? succeeded(null)
      : failed('PREVIEW_UNAVAILABLE', 'Could not preview the edited photo.');
  }

  async cardDocx(input, thumbnail) {
    const result = await this.#source(input);
    if (!result.ok) return result;
    const entry = result.value;
    const output = entry.output;
    const asset = entry.outputAsset ?? entry.asset;
    if (asset.format !== 'docx' || asset.bytes > docxPreviewLimit) return succeeded(null);
    const current = () => this.#editors.get(this.#key(input)) === entry && entry.output === output;
    const picture = await thumbnail(input.projectId + ':' + input.nodeId + ':' + asset.versionId, async () => {
      if (!current()) return superseded();
      if (output) return succeeded({ file: output.file });
      const copy = await this.#inputCopy(input, entry);
      return copy.ok ? succeeded({ ...copy.value, dispose: () => this.#open.discard(copy.value.directory) }) : copy;
    });
    return current() ? picture : superseded();
  }

  async update(input) {
    const key = this.#key(input);
    const entry = this.#editors.get(key);
    if (!entry || entry.asset.versionId !== input.versionId) return superseded();
    if (video.has(entry.asset.format) && input.change?.kind === 'selectClip') {
      if (Number.isInteger(input.change.index) && input.change.index >= 0 && input.change.index < 96) {
        entry.selectedClip = input.change.index;
      }
      return succeeded({ asset: entry.outputAsset ?? entry.asset, preview: entry.preview });
    }
    if (editorMedia(entry.asset.format) && input.change?.kind === 'media') {
      const recipe = input.change.recipe ?? {};
      if (!isMediaDraft(recipe)) return failed('INVALID_INPUT', 'Choose a photo or video draft.');
      entry.recipe = recipe;
      const saved = this.#saveDraft(input, recipe);
      if (!video.has(entry.asset.format)) {
        return this.#publishOutput({ ...input, change: { kind: 'media', recipe } }, entry, saved);
      }
      const result = await saved;
      return result.ok ? succeeded({ asset: entry.outputAsset ?? entry.asset, preview: entry.preview }) : result;
    }
    if (input.change?.kind === 'beginDocument' && ['pdf', 'docx'].includes(entry.asset.format)) {
      entry.documentWork?.resolve();
      entry.documentWork = { token: input.change.token, ...Promise.withResolvers() };
      entry.documentError = undefined;
      return succeeded(null);
    }
    if (input.change?.kind === 'endDocument') {
      if (entry.documentWork?.token === input.change.token) {
        entry.documentError = typeof input.change.error === 'string' ? input.change.error.slice(0, 300) : undefined;
        entry.documentWork.resolve();
        entry.documentWork = undefined;
      }
      return succeeded(null);
    }
    return this.#publishOutput(input, entry);
  }

  #publishOutput(input, entry, saved) {
    const key = this.#key(input);
    entry.token?.abort();
    const token = new AbortController();
    entry.token = token;
    const latest = () => this.#editors.get(key) === entry && entry.token === token;
    const previous = entry.pending;
    const pending = (async () => {
      if (saved) {
        const result = await saved;
        if (!result.ok) return result;
        if (!latest()) return superseded();
      }
      return this.#update(input, entry, latest, token.signal, previous);
    })().catch(error =>
      latest() ? failed('EDITOR_RENDER', error.message || 'Could not update Editor output.') : superseded());
    entry.pending = pending;
    return pending;
  }

  #renderVideo(input, entry, recipe, context) {
    if (entry.videoWork && entry.videoWork.recipe === recipe) return entry.videoWork.pending;
    if (entry.renderedRecipe === recipe && !entry.videoWork) {
      return Promise.resolve(succeeded({ asset: entry.outputAsset ?? entry.asset, preview: entry.preview }));
    }
    entry.token?.abort();
    const token = new AbortController();
    entry.token = token;
    const latest = () => this.#editors.get(this.#key(input)) === entry && entry.token === token;
    const previous = entry.pending;
    const progress = { phase: 'preparing', startedAt: Date.now() };
    const started = performance.now();
    let attemptStartedAt;
    let backend;
    let fallback;
    const report = (state, detail) => {
      if (latest()) this.#renderStatus(input.projectId, input.nodeId, { state, detail, pulse: context?.pulse, signalAt: context?.signalAt,
        sourceVersion: input.versionId, render: {
        ...progress, ...(state !== 'running' && { finishedAt: Date.now() }),
      } });
    };
    const updateProgress = (phase, fraction) => {
      if (phase === 'rendering' && (fraction === 0 || attemptStartedAt === undefined)) attemptStartedAt = Date.now();
      progress.phase = phase;
      progress.fraction = fraction;
      progress.remainingMs = phase === 'rendering' && fraction > 0
        ? (Date.now() - attemptStartedAt) * (1 - fraction) / fraction : undefined;
      report('running');
    };
    report('running');
    const pending = this.#update({ ...input, change: { kind: 'media', recipe: recipe ?? {} } },
      entry, latest, token.signal, previous, updateProgress, (encoding, retried) => {
        backend = encoding;
        fallback = retried;
      }).catch(error =>
      latest() ? failed('EDITOR_RENDER', error.message || 'Could not render the video.') : superseded()
    ).then(result => {
      if (latest() && result.ok) entry.renderedRecipe = recipe;
      report(result.ok ? 'done' : 'error', result.error?.message);
      if (backend || !result.ok) this.#renderDiagnostic({ ...input, ...context, backend, fallback,
        duration: performance.now() - started, errorCode: result.error?.code });
      if (entry.videoWork?.pending === pending) entry.videoWork = undefined;
      return result;
    });
    entry.videoWork = { recipe, pending };
    entry.pending = pending;
    return pending;
  }

  async #update(input, entry, latest, signal, previous, updateRender, onBackend) {
    const { projectId, nodeId, versionId, change } = input;
    const format = entry.asset.format;
    let output;
    let workbook;
    try {
      if (!change || typeof change !== 'object') return failed('INVALID_INPUT', 'Choose an Editor edit.');
      if (change.kind === 'table' && tables.has(format) && entry.workbook) {
        await previous;
        if (!latest()) return superseded();
        const result = await this.#copy(projectId, format, async destination => {
          const reply = await this.#core(input, { kind: 'writeLiveEditorTable', id: nodeId, version: versionId,
            workbook: entry.workbook, edit: change.edit, destination });
          if (reply.ok) workbook = reply.value;
          return reply;
        });
        if (!result.ok) return result;
        output = result.value;
      } else if (change.kind === 'media' && editorMedia(format)) {
        if (updateRender) {
          await previous;
          if (!latest()) return superseded();
          if (sameTimelineRender(entry.renderedRecipe, change.recipe)) {
            return succeeded({ asset: entry.outputAsset ?? entry.asset, preview: entry.preview });
          }
        } else await wait(140, undefined, { signal });
        if (!latest()) return superseded();
        const copy = entry.mediaSource ??= this.#inputCopy(input, entry);
        const source = await copy;
        if (!source.ok) {
          if (entry.mediaSource === copy) entry.mediaSource = undefined;
          return source;
        }
        if (!latest()) return superseded();
        let unchanged = false;
        const result = await this.#copy(projectId, format, async destination => {
          unchanged = !await renderEditorMedia(source.value.file, destination, format, change.recipe,
            source.value.directory, signal, Boolean(updateRender) && this.#acceleration(),
            updateRender && (fraction => updateRender('rendering', .96 * fraction)), onBackend);
          return unchanged ? superseded() : succeeded();
        });
        if (!result.ok && !unchanged) return result;
        output = result.value;
      } else if (change.kind === 'text' && ['txt', 'md', 'py', 'json'].includes(format) && typeof change.text === 'string') {
        await new Promise(resolve => setTimeout(resolve, 80));
        if (!latest()) return superseded();
        if (format === 'py' && Buffer.byteLength(change.text) > 256 * 1024) {
          return failed('EDITOR_RENDER', 'Python editing supports up to 256 KiB.');
        }
        if (format === 'json') {
          try { JSON.parse(change.text); } catch { return failed('EDITOR_RENDER', 'Fix the JSON syntax to update the file on Files.'); }
        }
        const result = await this.#copy(projectId, format, async destination => {
          await writeFile(destination, change.text, { flag: 'wx' });
          return succeeded();
        });
        if (!result.ok) return result;
        output = result.value;
      } else if (change.kind === 'document' && ['pdf', 'docx'].includes(format) && change.bytes instanceof Uint8Array) {
        const result = await this.#copy(projectId, format, async destination => {
          await writeFile(destination, change.bytes, { flag: 'wx' });
          return succeeded();
        });
        if (!result.ok) return result;
        output = result.value;
      } else {
        return failed('INVALID_INPUT', 'This edit does not match the file format.');
      }
      await previous;
      if (!latest()) return superseded();
      updateRender?.('finishing', .97);
      const reply = await this.#core(input, { kind: 'liveEditorOutput', id: nodeId, version: versionId, file: output?.file });
      if (!reply.ok) return reply;
      await this.#releasePreview(entry);
      if (entry.output) await this.#open.discard(entry.output.directory);
      entry.preview = undefined;
      entry.photoRecipe = photo.has(format) && change.kind === 'media' ? change.recipe : undefined;
      entry.output = output;
      entry.outputAsset = reply.value;
      output = undefined;
      if (!updateRender && change.kind !== 'media') entry.recipe = undefined;
      if (workbook) entry.workbook = workbook;
      const published = entry.output;
      entry.presentation = published && (video.has(format) || editorMedia(format) && reply.value.versionId !== versionId)
        ? this.#showResult(input, entry, published, reply.value.versionId,
          () => this.#editors.get(this.#key(input)) === entry && entry.output === published).catch(() => {}) : undefined;
      await entry.presentation;
      if (latest()) this.#changed(projectId, nodeId);
      return succeeded({ asset: reply.value, workbook, preview: entry.preview });
    } finally {
      if (output) await this.#open.discard(output.directory);
    }
  }

  async #showResult(input, entry, copy, outputVersion, isCurrent) {
    const { format } = entry.asset;
    const movie = video.has(format);
    let staged;
    let lease;
    try {
      if (format === 'mkv') {
        // Both Editor encoders write H.264/AAC to MKV. Rewrap the same streams
        // for Chromium without encoding the picture a second time.
        const result = await this.#copy(input.projectId, 'mp4', async destination => {
          await runWorkflowMedia(['-protocol_whitelist', 'file', '-i', copy.file,
            '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', destination], copy.directory);
          return succeeded();
        });
        if (!result.ok) return;
        staged = result.value;
      } else if (format === 'tiff') {
        const result = await this.#copy(input.projectId, 'png', destination =>
          this.#core(input, { kind: 'exportLiveEditorPhoto', id: input.nodeId, version: input.versionId,
            outputVersion, destination }));
        if (!result.ok) return;
        staged = result.value;
      }
      const playback = staged ?? copy;
      if (!isCurrent() || !playback) return;
      // Editor MOV results contain H.264/AAC. Chromium opens these with its MP4 media type.
      const playbackFormat = format === 'mkv' || format === 'mov' ? 'mp4' : format;
      const display = { ...playback, borrowed: !staged };
      lease = movie ? await this.#open.presentVideo(display, playbackFormat, input.nodeId, true)
        : await this.#open.presentImage(display, true);
      if (isCurrent()) {
        entry.preview = lease;
        staged = undefined;
        lease = undefined;
      }
    } finally {
      if (lease) await (movie ? this.#open.releaseVideo(lease) : this.#open.releaseImage(lease));
      else if (staged) await this.#open.discard(staged.directory);
    }
  }

  async ready(projectId, nodeId, renderContext) {
    const current = await this.#core({ projectId }, { kind: 'liveEditorInput', id: nodeId });
    if (!current.ok) return;
    const source = await this.#source({ projectId, nodeId, versionId: current.value.asset.versionId });
    if (!source.ok) {
      if (current.value.asset.format === 'py') throw new Error('Unable to restore the saved Python file.');
      return;
    }
    const entry = source.value;
    if (video.has(entry.asset.format)) {
      if (renderContext) await this.#readyVideo({ projectId, nodeId, versionId: entry.asset.versionId }, entry, renderContext);
      return;
    }
    while (entry.documentWork) await entry.documentWork.promise;
    if (entry.documentError) throw new Error(entry.documentError);
    while (entry.pending) {
      const pending = entry.pending;
      const reply = await pending;
      if (pending !== entry.pending) continue;
      if (!reply.ok && reply.error.code !== 'SOURCE_CHANGED') throw new Error(reply.error.message);
      break;
    }
  }

  async render(projectId, nodeId, expectedVersion, context) {
    const generation = this.#generation;
    const requested = this.#editors.get(this.#key({ projectId, nodeId }));
    const recipe = requested?.recipe;
    const result = await this.#core({ projectId }, { kind: 'liveEditorInput', id: nodeId });
    if (generation !== this.#generation) throw new Error('The Editor project changed.');
    if (!result.ok) throw new Error(result.error.message);
    if (!video.has(result.value.asset.format)) throw new Error('Connect a video before rendering Editor.');
    if (expectedVersion !== undefined && result.value.asset.versionId !== expectedVersion) {
      throw new Error('The Editor input changed.');
    }
    const input = { projectId, nodeId, versionId: result.value.asset.versionId };
    const source = await this.#source(input);
    if (!source.ok) throw new Error(source.error.message);
    const entry = source.value;
    const rendered = await this.#renderVideo(input, entry, entry === requested ? recipe : entry.recipe, context);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return rendered.value;
  }

  async #readyVideo(input, entry, context) {
    while (entry.videoWork || entry.recipe !== entry.renderedRecipe) {
      const recipe = entry.recipe;
      const reply = await this.#renderVideo(input, entry, recipe, context);
      if (this.#editors.get(this.#key(input)) !== entry) throw new Error('The Editor input changed.');
      if (entry.recipe !== recipe || entry.videoWork) continue;
      if (!reply.ok) throw new Error(reply.error.message);
    }
    return { asset: entry.outputAsset ?? entry.asset, preview: entry.preview };
  }
}
