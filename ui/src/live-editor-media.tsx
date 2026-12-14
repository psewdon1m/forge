import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Crop, Pipette, RotateCcw } from 'lucide-react';
import { resetEditorControl } from './editor-reset';
import { LiveEffectsFrame } from './live-editor-effects';
import { defaultLens, LensGrid } from './editor-lens';
import { timelineSegments } from '../../apps/desktop/editor-timeline-placement.mjs';
import { visualEffects } from '../../apps/desktop/live-editor-visuals.mjs';
import { editedMediaSize, EditorMediaFrame } from './live-editor-framing';
import { EditorTimeline, type TimelineSelection } from './editor-timeline';
import { clampTime, clipEpsilon, sourceClips, sourcePosition, timelineLayout } from './editor-video-tracks';
import { requestPlaybackSource } from './media-playback';
import { MediaViewControls, type MediaView } from './media-view-tools';
import { videoFormat } from './video-player';
import type { AssetRef } from './project-api';
import type { MediaAdjustments, MediaRecipe, PublishEditor, TimelineClip } from './live-editor';

type AdjustmentKeys<T> = { [Key in keyof MediaAdjustments]-?: NonNullable<MediaAdjustments[Key]> extends T ? Key : never }[keyof MediaAdjustments];
type NumericKey = AdjustmentKeys<number>;
type ColorKey = AdjustmentKeys<string>;
type Slider = [NumericKey, string, number, number, { step?: number; initial?: number; help?: string; unit?: '%' | '×' | ''; scale?: number }?];
const tone: Slider[] = [
  ['exposure', 'Exposure', -2, 2], ['contrast', 'Contrast', -.8, 1],
  ['saturation', 'Saturation', -1, 2], ['temperature', 'Temperature', -1, 1], ['tint', 'Tint', -1, 1],
];
const texture: Slider[] = [
  ['blur', 'Gaussian blur', 0, .05, { step: .0005, help: 'Set the Gaussian blur scale as a percentage of the shorter frame edge. Zero disables blur.' }],
  ['vignetteDarkness', 'Vignette darkness', 0, 1], ['vignetteCoverage', 'Vignette coverage', 0, 1, { initial: .65 }],
  ['sharpen', 'Sharpen', 0, 1.5], ['grain', 'Grain', 0, 1],
  ['grainThreshold', 'Grain threshold', 0, 1, { help: 'Keep grain out of tones darker than this level.' }],
  ['grainSize', 'Grain size', 1, 12, { initial: 1, step: 1, help: 'Increase for coarser grain.' }],
];
const lens: Slider[] = [
  ['distortion', 'Distortion', -1, 1, { unit: '', scale: 1 }],
  ['squeeze', 'Anamorphic squeeze', .5, 2, { unit: '×', scale: 1, initial: 1 }],
  ['curvatureX', 'Curvature X', -1, 1, { unit: '', scale: 1 }],
  ['curvatureY', 'Curvature Y', -1, 1, { unit: '', scale: 1 }],
];
const boxes = [
  { key: 'letterbox', name: 'Letterbox', first: 'letterboxTop', firstLabel: 'Top', last: 'letterboxBottom', lastLabel: 'Bottom', color: 'letterboxColor' },
  { key: 'pillarbox', name: 'Pillarbox', first: 'pillarboxLeft', firstLabel: 'Left', last: 'pillarboxRight', lastLabel: 'Right', color: 'pillarboxColor' },
] as const;
const unedited: MediaAdjustments = {};
type EditHistory = { undo: MediaRecipe[]; redo: MediaRecipe[] };

function ToneColor({ label, value, preview, commit }: {
  label: string; value: string; preview: (value: string) => void; commit: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const finish = useEffectEvent(() => commit());
  useEffect(() => {
    const element = field.current;
    const change = () => finish();
    element?.addEventListener('change', change);
    return () => element?.removeEventListener('change', change);
  }, []);
  type Sampler = new () => { open: () => Promise<{ sRGBHex: string }> };
  const sampler = (window as Window & { EyeDropper?: Sampler }).EyeDropper;
  async function sample() {
    if (!sampler) { field.current?.showPicker(); return; }
    try {
      const { sRGBHex } = await new sampler().open();
      preview(sRGBHex);
      commit();
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') field.current?.focus();
    }
  }
  return <div className="live-media-color">
    <label><span>{label}</span><input ref={field} type="color" value={value}
      onInput={event => preview(event.currentTarget.value)} onBlur={commit} /></label>
    <button type="button" aria-label={label + ' eyedropper'} data-help="Sample a color from the screen."
      onClick={() => void sample()}><Pipette size={14} /></button>
  </div>;
}

function AdjustmentValue({ name, value, min, max, unit, step, reset, onChange }: {
  name: string; value: number; min: number; max: number; unit: '%' | '×' | ''; step: number; reset: () => void;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  function apply() {
    setDraft(undefined);
    const text = draft?.trim().replace(/\s*(?:%|×|x)$/i, '').replace(',', '.');
    if (!text || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return;
    const number = Number(text);
    if (Number.isFinite(number)) onChange(Math.max(min, Math.min(max, +(Math.round(number / step) * step).toFixed(5))));
  }
  return <span className="live-media-value">
    <input type="text" inputMode="decimal" aria-label={name + ' value' + (unit ? ' (' + unit + ')' : '')} value={draft ?? value}
      data-help="Type a value and press Enter or leave the field to apply. Escape cancels. Ctrl + click resets."
      {...resetEditorControl(() => { setDraft(undefined); reset(); })}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.currentTarget.value)} onBlur={apply}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter') event.currentTarget.blur();
        else setDraft(undefined);
      }} />
    <span aria-hidden="true">{unit}</span>
  </span>;
}

export function MediaEditor({ projectId, nodeId, sourceId, asset, recipe, preview, photoRecipe, publish, report }: {
  projectId: string; nodeId: string; sourceId: string; asset: AssetRef; recipe?: MediaRecipe; preview?: string; photoRecipe?: MediaRecipe;
  publish: PublishEditor; report: (message: string) => void;
}) {
  const video = videoFormat(asset.format) ? asset.format : undefined;
  const [draft, setDraft] = useState(recipe ?? unedited);
  const [source, setSource] = useState<string>();
  const [rendered, setRendered] = useState(preview);
  const [openingPhotoSize, setOpeningPhotoSize] = useState<{ width: number; height: number }>();
  const [rendering, setRendering] = useState(false);
  const [inspectResult, setInspectResult] = useState(false);
  const [framing, setFraming] = useState(false);
  const [guides, setGuides] = useState<MediaView>({});
  const [sourceSize, setSourceSize] = useState<{ width: number; height: number }>();
  const [resultSize, setResultSize] = useState<typeof sourceSize>();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [renderedDuration, setRenderedDuration] = useState(0);
  const [rate, setRate] = useState(30);
  const [sourceAudio, setSourceAudio] = useState<boolean>();
  const [selection, setSelection] = useState<TimelineSelection>();
  const [scrubbedClip, setScrubbedClip] = useState<number>();
  const [history, setHistory] = useState<EditHistory>({ undo: [], redo: [] });
  const historyRef = useRef(history);
  const workbench = useRef<HTMLDivElement>(null);
  const sourceLength = useRef<number>(undefined);
  const player = useRef<HTMLVideoElement>(null);
  const mediaElement = useRef<HTMLVideoElement | HTMLImageElement | null>(null);
  const [photoResult, setPhotoResult] = useState(preview && photoRecipe && recipe && JSON.stringify(photoRecipe) === JSON.stringify(recipe)
    ? { src: preview, recipe } : undefined);
  const [loadedResult, setLoadedResult] = useState<string>();
  const audioPlayers = useRef<HTMLAudioElement[]>([]);
  const cursor = useRef(0);
  const draftRef = useRef(draft);
  const sent = useRef(draft);
  const publication = useRef<ReturnType<PublishEditor>>(undefined);
  const renderRequest = useRef(0);
  const sliderDrag = useRef<NumericKey>(undefined);
  const [showLensGrid, setShowLensGrid] = useState(false);
  const reportRef = useRef(report);
  reportRef.current = report;
  useLayoutEffect(() => () => { renderRequest.current++; }, []);
  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    const stop = new AbortController();
    let url: string | undefined;
    let media = Boolean(video);
    const input = { projectId, nodeId: sourceId, versionId: asset.versionId };
    const request = video
      ? async () => {
        const reply = await api.videoOpen({ ...input, format: video, inline: true, timeline: true,
          compatibility: video === 'mkv' || video === 'mov' ? 'playback' : undefined });
        if (reply.ok && reply.value.timeline && !stop.signal.aborted) {
          const tracks = reply.value.timeline;
          if (tracks.rate) setRate(tracks.rate);
          sourceLength.current = tracks.duration;
          setSourceAudio(tracks.hasAudio);
        }
        return reply.ok ? { ok: true as const, value: { src: reply.value.src, media: true } } : reply;
      } : () => api.viewerAsset({ ...input, editorPixels: true });
    const close = (address: string) => media ? api.videoRelease(address) : api.releaseImage(address);
    void requestPlaybackSource(request, stop.signal).then(reply => {
      if (!reply) return;
      if (!reply.ok) { if (!stop.signal.aborted) reportRef.current(reply.error.message); return; }
      media = reply.value.media;
      if (stop.signal.aborted) void close(reply.value.src);
      else {
        url = reply.value.src;
        setSource(url);
      }
    }).catch(error => { if (!stop.signal.aborted) reportRef.current(error.message); });
    return () => { stop.abort(); if (url) void close(url); };
  }, [asset.versionId, projectId, sourceId, video]);

  useEffect(() => {
    if (!video || !source || sourceAudio === false) return;
    const players = [new Audio(source), new Audio(source)];
    for (const element of players) element.preload = 'none';
    audioPlayers.current = players;
    return () => {
      audioPlayers.current = [];
      for (const element of players) {
        element.pause();
        element.removeAttribute('src');
        element.load();
      }
    };
  }, [video, source, sourceAudio]);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api) return;
    let active = true;
    const unsubscribe = api.onLiveEditorChanged?.((project, node) => {
      if (project !== projectId || node !== nodeId) return;
      void api.liveEditorOpen({ projectId, nodeId, versionId: asset.versionId }).then(reply => {
        if (!active || !reply.ok) return;
        if (video) { setRendered(reply.value.preview ?? source); return; }
        const { preview, photoRecipe } = reply.value;
        const recipe = draftRef.current;
        if (preview && photoRecipe && JSON.stringify(photoRecipe) === JSON.stringify(recipe)) {
          setPhotoResult({ src: preview, recipe });
        }
      }).catch(() => {});
    });
    return () => { active = false; unsubscribe?.(); };
  }, [projectId, nodeId, asset.versionId, video, source]);

  function updateHistory(next: EditHistory) {
    historyRef.current = next;
    setHistory(next);
  }

  function commit(recordHistory = true) {
    const next = draftRef.current;
    const previous = sent.current;
    if (previous === next) return publication.current;
    if (JSON.stringify(previous) === JSON.stringify(next)) {
      draftRef.current = previous;
      setDraft(previous);
      return publication.current;
    }
    if (recordHistory) {
      updateHistory({ undo: [...historyRef.current.undo.slice(-99), previous], redo: [] });
    }
    sent.current = next;
    publication.current = publish({ kind: 'media', recipe: next });
    if (!video) void publication.current.then(result => {
      if (result?.preview && draftRef.current === next) setPhotoResult({ src: result.preview, recipe: next });
    });
    return publication.current;
  }

  function change(next: MediaRecipe, publishNow = true, recordHistory = true) {
    draftRef.current = next;
    setDraft(next);
    setInspectResult(false);
    if (publishNow) commit(recordHistory);
  }

  function adjust([key, name, min, max, options]: Slider) {
    const initial = options?.initial ?? (key === 'volume' ? 1 : 0);
    const value = adjustments[key] ?? (key === 'vignetteDarkness' ? adjustments.vignette : undefined) ?? initial;
    const scale = options?.scale ?? (key === 'grainSize' ? 1 : 100);
    const unit = options?.unit ?? (scale === 1 ? '×' : '%');
    const step = options?.step ?? .01;
    const write = (next: number) => {
      if (next !== value) updateAdjustments({ ...currentAdjustments(), [key]: next });
    };
    const reset = () => {
      sliderDrag.current = undefined;
      write(initial);
    };
    const finish = () => {
      if (sliderDrag.current !== key) return;
      sliderDrag.current = undefined;
      commit();
    };
    return <div className="live-media-adjustment" key={key}><span>{name}</span>
      <input type="range" className="comparison-slider" aria-label={name} value={value} min={min} max={max}
        step={step} data-help={options?.help}
        {...resetEditorControl(reset)}
        onPointerDown={event => { if (event.button === 0) sliderDrag.current = key; }}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onBlur={finish}
        onChange={event => updateAdjustments({ ...currentAdjustments(), [key]: event.currentTarget.valueAsNumber }, sliderDrag.current !== key)} />
      <AdjustmentValue key={video ? adjustmentIndex : undefined} name={name} value={+(value * scale).toFixed(5)}
        min={min * scale} max={max * scale} unit={unit} step={step * scale} reset={reset} onChange={next => write(next / scale)} />
    </div>;
  }

  const showingRender = Boolean(video && rendered && inspectResult);
  // A saved thumbnail can fill the workbench while its source is opening.
  // Switch to the decoded result only when it is the same draft the user sees.
  const openingPhoto = !video && !sourceSize && preview;
  const src = showingRender ? rendered : source;
  const clips = useMemo(() => sourceClips(draft, duration), [draft, duration]);
  const output = useMemo(() => sourceClips(unedited, renderedDuration), [renderedDuration]);
  const displayClips = showingRender ? output : clips;
  const layout = useMemo(() => timelineLayout(sourceAudio === false
    ? displayClips.map(clip => ({ ...clip, audio: false })) : displayClips), [displayClips, sourceAudio]);
  const outputSize = useMemo(() => {
    if (!video || !sourceSize || showingRender) return;
    const frames = timelineSegments(layout).flatMap(segment => segment.index === undefined ? [] :
      [editedMediaSize(sourceSize, layout.items[segment.index].adjustments ?? unedited)]);
    if (!frames.length) return;
    const even = (value: number) => Math.ceil(value / 2) * 2;
    return { width: even(Math.max(...frames.map(frame => frame.width))), height: even(Math.max(...frames.map(frame => frame.height))) };
  }, [video, sourceSize, showingRender, layout]);
  const playhead = sourcePosition(layout, time);
  const adjustmentIndex = selection && clips[selection.index] ? selection.index : playhead?.segment.index ?? -1;
  const adjustmentClip = clips[adjustmentIndex];
  const volume = layout.items[adjustmentIndex]?.audioSpan?.volume;
  const adjustments = video ? { ...adjustmentClip?.adjustments, ...(volume === undefined ? {} : { volume }) } : draft;
  const previewClip = framing ? clips[adjustmentIndex] : scrubbedClip === undefined ? playhead?.clip : clips[scrubbedClip];
  const gap = Boolean(video && playhead && !previewClip);
  const previewAdjustments = showingRender || openingPhoto ? unedited : video ? previewClip?.adjustments ?? unedited : draft;
  const effects = useMemo(() => visualEffects(previewAdjustments), [previewAdjustments]);
  const exactPhoto = !video && !framing && photoResult?.recipe === draft ? photoResult?.src : undefined;
  useEffect(() => {
    if (!video || showingRender || adjustmentIndex < 0) return;
    void publish({ kind: 'selectClip', index: adjustmentIndex });
  }, [video, showingRender, adjustmentIndex]);
  const canAdjust = video ? !showingRender && adjustmentIndex >= 0 && !adjustmentClip?.videoHidden : Boolean(sourceSize);
  const canAdjustVolume = !showingRender && adjustmentIndex >= 0 && volume !== undefined;
  const cropActive = framing && canAdjust;
  const visibleGuides = { ...guides, thirds: guides.thirds ?? cropActive };

  useEffect(() => {
    if (player.current) {
      player.current.volume = Math.min(1, previewAdjustments.volume ?? 1);
      player.current.muted = !showingRender;
    }
  }, [previewAdjustments.volume, showingRender]);

  const playbackLayout = useEffectEvent(() => layout);
  useEffect(() => {
    const element = player.current;
    if (!element || !playing || !playbackLayout().duration) return;
    let frame: number;
    let stopped = false;
    let point: ReturnType<typeof sourcePosition>;
    let startedAt: number;
    let startTime: number;
    const voices = showingRender ? [] : audioPlayers.current;
    const last = voices.map(() => -1);
    function syncAudio(seconds: number, layout: ReturnType<typeof timelineLayout>) {
      voices.forEach((voice, track) => {
        const section = layout.sound[track].find(segment => seconds < segment.end - clipEpsilon);
        const index = section?.index;
        const clip = index === undefined ? undefined : layout.items[index].audioSpan;
        if (!clip || clip.muted) {
          if (!voice.paused) voice.pause();
          last[track] = -1;
          return;
        }
        const sourceTime = clip.start + Math.max(0, seconds - clip.offset);
        voice.volume = Math.min(1, clip.volume);
        if (last[track] !== index || (!voice.seeking && Math.abs(voice.currentTime - sourceTime) > .18)) {
          voice.currentTime = sourceTime;
        }
        last[track] = index!;
        if (voice.paused && !voice.ended) void voice.play().catch(() => {});
      });
    }
    function startSegment(seconds: number, layout: ReturnType<typeof timelineLayout>) {
      point = sourcePosition(layout, seconds);
      startTime = seconds;
      startedAt = performance.now();
      syncAudio(seconds, layout);
      if (!element || !point) return;
      if (point.source === undefined) { element.pause(); return; }
      element.muted = !showingRender;
      element.volume = Math.min(1, point.clip?.adjustments?.volume ?? 1);
      if (Math.abs(element.currentTime - point.source) > clipEpsilon) element.currentTime = point.source;
      if (element.paused) void element.play().catch(() => {
        if (!stopped) { setPlaying(false); reportRef.current('Could not play this video.'); }
      });
    }
    function update() {
      if (!element || !point) return;
      const layout = playbackLayout();
      const seconds = point.source === undefined ? startTime + (performance.now() - startedAt) / 1000
        : element.ended ? point.segment.end
        : element.seeking ? cursor.current : startTime + element.currentTime - point.source;
      if (seconds >= point.segment.end - clipEpsilon) {
        setPosition(point.segment.end);
        if (point.segment.end >= layout.duration - clipEpsilon) {
          element.pause();
          for (const voice of voices) voice.pause();
          setPlaying(false);
          return;
        }
        startSegment(point.segment.end, layout);
      } else {
        const time = Math.max(startTime, seconds);
        setPosition(time);
        syncAudio(time, layout);
      }
      frame = requestAnimationFrame(update);
    }
    startSegment(cursor.current, playbackLayout());
    frame = requestAnimationFrame(update);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      element.pause();
      for (const voice of voices) voice.pause();
    };
  }, [playing, src, showingRender, sourceAudio]);

  function setPosition(second: number) {
    cursor.current = second;
    setTime(second);
  }
  function setSourceTime(second: number) {
    if (player.current && Math.abs(player.current.currentTime - second) > clipEpsilon) player.current.currentTime = second;
  }
  function seek(second: number, target = layout) {
    const time = clampTime(second, target.duration);
    setScrubbedClip(undefined);
    setPosition(time);
    const point = sourcePosition(target, time);
    if (point?.source !== undefined) setSourceTime(point.source);
  }
  function scrubSource(index: number, second: number) {
    const clip = layout.items[index];
    setScrubbedClip(index);
    setPosition(clip.offset + (second - clip.start));
    setSourceTime(second);
  }
  function pause() {
    player.current?.pause();
    for (const player of audioPlayers.current) player.pause();
    setPlaying(false);
  }
  function playPause() {
    if (!player.current || !layout.duration) return;
    if (playing) { pause(); return; }
    setFraming(false);
    seek(cursor.current >= layout.duration - clipEpsilon ? 0 : cursor.current);
    setPlaying(true);
  }
  function editClips(next: TimelineClip[]) {
    pause();
    change({ clips: next });
    seek(cursor.current, timelineLayout(next));
  }

  function recall(forward: boolean) {
    const { undo, redo } = historyRef.current;
    const from = forward ? redo : undo;
    const next = from.at(-1);
    if (!next) return;
    const current = draftRef.current;
    updateHistory(forward ? { undo: [...undo, current], redo: from.slice(0, -1) }
      : { undo: from.slice(0, -1), redo: [...redo, current] });
    change(next, true, false);
    if (video) {
      pause();
      setSelection(undefined);
      seek(cursor.current, timelineLayout(sourceClips(next, duration)));
    }
  }

  const historyShortcut = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target;
    const key = event.code === 'KeyZ' ? 'z' : event.code === 'KeyY' ? 'y' : event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.defaultPrevented ||
      !['z', 'y'].includes(key) || !(target instanceof Element)) return;
    const boundary = workbench.current?.closest('.plain-workbench');
    if (!boundary || (target !== document.body && !boundary.contains(target)) ||
      target.closest('input:not([type="range"]):not([type="color"]):not([type="checkbox"]), textarea, select, [contenteditable], [role="menu"], [role="dialog"]')) return;
    event.preventDefault();
    event.stopPropagation();
    recall(key === 'y' || event.shiftKey);
  });

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => historyShortcut(event);
    window.addEventListener('keydown', keyDown, true);
    return () => window.removeEventListener('keydown', keyDown, true);
  }, []);

  function currentAdjustments() {
    if (!video) return draftRef.current;
    const clip = sourceClips(draftRef.current, duration)[adjustmentIndex];
    return { ...clip?.adjustments, ...(clip?.audio && clip.audio.volume !== undefined ? { volume: clip.audio.volume } : {}) };
  }

  function showAdjustmentClip() {
    if (!video) return;
    const clip = layout.items[adjustmentIndex];
    if (clip && !clip.videoHidden && (scrubbedClip ?? playhead?.segment.index) !== adjustmentIndex) {
      pause();
      scrubSource(adjustmentIndex, clip.start);
    }
  }

  function updateAdjustments(next: MediaAdjustments, publishNow = true) {
    if (!video) { change(next, publishNow); return; }
    if (!canAdjust && !canAdjustVolume) return;
    showAdjustmentClip();
    const current = sourceClips(draftRef.current, duration);
    change({ clips: current.map((clip, index) => index === adjustmentIndex ? {
      ...clip, adjustments: next, audio: clip.audio ? { ...clip.audio, volume: next.volume ?? 1 } : clip.audio,
    } : clip) }, publishNow);
  }

  function showResult(show: boolean) {
    pause();
    setScrubbedClip(undefined);
    setPosition(0);
    if (show) setRenderedDuration(0);
    setInspectResult(show);
  }

  async function renderVideo() {
    const id = ++renderRequest.current;
    const recipe = draftRef.current;
    setRendering(true);
    try {
      const saved = commit();
      if (saved && !await saved) return;
      if (id !== renderRequest.current) return;
      const result = await publish({ kind: 'renderVideo' });
      if (!result || id !== renderRequest.current) return;
      const preview = result.preview ?? (result.asset.versionId === asset.versionId ? source : undefined);
      if (preview) {
        setRendered(preview);
        if (recipe === draftRef.current && !showingRender) showResult(true);
      }
    } finally { if (id === renderRequest.current) setRendering(false); }
  }

  const colorControl = (key: ColorKey, label: string, fallback: string) => <ToneColor label={label}
    value={adjustments[key] ?? fallback} preview={value => updateAdjustments({ ...currentAdjustments(), [key]: value }, false)}
    commit={commit} />;

  return <div ref={workbench} className={'live-media' + (video ? ' has-timeline' : '')}>
    <div className="live-media-workspace">
      <EditorMediaFrame source={showingRender ? resultSize : openingPhoto ? openingPhotoSize : sourceSize} draft={previewAdjustments}
        framing={cropActive} outputSize={outputSize} guides={visibleGuides} onDraft={updateAdjustments} onCommit={commit}
        onApply={() => { commit(); setFraming(false); }} renderFrame={frame => !gap && (
          <>
            {effects.active && (!exactPhoto || loadedResult !== exactPhoto) ?
              <LiveEffectsFrame source={mediaElement} frame={frame} effects={effects} opaque={Boolean(video) || asset.format === 'jpeg'} /> : null}
            {exactPhoto && <img className="live-media-processed" src={exactPhoto} alt=""
              data-exact-result={loadedResult === exactPhoto || undefined} hidden={loadedResult !== exactPhoto}
              onLoad={() => setLoadedResult(exactPhoto)} />}
            {showLensGrid && !cropActive && <LensGrid lens={{ ...defaultLens, ...previewAdjustments }} />}
          </>
        )}>
        {video ? src && <video ref={element => { player.current = element; mediaElement.current = element; }} src={src} crossOrigin="anonymous" preload="metadata" playsInline
          style={{ visibility: gap ? 'hidden' : undefined }}
          onLoadedMetadata={event => {
            const element = event.currentTarget;
            if (showingRender) setRenderedDuration(Number.isFinite(element.duration) ? element.duration : 0);
            else setDuration(sourceLength.current ?? (Number.isFinite(element.duration) ? element.duration : 0));
            (showingRender ? setResultSize : setSourceSize)({ width: element.videoWidth, height: element.videoHeight });
            element.volume = Math.min(1, previewAdjustments.volume ?? 1);
            setPosition(0);
          }}
          onError={() => report('This video preview could not be played.')} /> : <>
          {source && <img ref={element => { mediaElement.current = element; }} src={source} crossOrigin="anonymous" alt={asset.name} draggable={false} hidden={!sourceSize}
            onLoad={({ currentTarget: image }) => setSourceSize({ width: image.naturalWidth, height: image.naturalHeight })}
            onError={() => report('This image preview could not be opened.')} />}
          {openingPhoto && <img src={openingPhoto} alt={asset.name} draggable={false}
            onLoad={({ currentTarget: image }) => setOpeningPhotoSize({
              width: image.naturalWidth, height: image.naturalHeight,
            })} />}
        </>}
        {gap && <div className="live-media-gap" aria-hidden="true" />}
      </EditorMediaFrame>
      {!src && !openingPhoto && <p className="live-media-loading" role="status">Preparing preview…</p>}
    </div>
    <aside className="live-media-controls" aria-label="Adjustments">
      {video && canAdjust && <output className="live-media-clip-label" aria-label="Clip receiving adjustments">
        Clip {String(adjustmentIndex + 1).padStart(2, '0')}
      </output>}
      <div className="live-media-actions">
        <button type="button" disabled={!sourceSize || !canAdjust} aria-pressed={framing && canAdjust}
          onClick={() => { pause(); showAdjustmentClip(); setFraming(!framing); }}>
          <Crop size={14} /> Crop &amp; rotate
        </button>
        <button type="button" disabled={!canAdjust || !Object.keys(adjustments).length} onClick={() => {
          updateAdjustments(unedited);
        }}><RotateCcw size={14} /> Reset edits</button>
      </div>
      <MediaViewControls value={{ ...visibleGuides, flipX: adjustments.flipX, flipY: adjustments.flipY }}
        disableFlip={!canAdjust || !sourceSize} onChange={key => {
          if (key !== 'flipX' && key !== 'flipY') {
            setGuides({ ...visibleGuides, [key]: !visibleGuides[key] });
            return;
          }
          const next = { ...currentAdjustments() };
          if (next[key]) delete next[key];
          else next[key] = true;
          const [near, far] = key === 'flipX' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
          if (next[near] !== undefined || next[far] !== undefined) [next[near], next[far]] = [next[far], next[near]];
          updateAdjustments(next);
        }} />
      <fieldset disabled={!canAdjust}><legend>Tone</legend>{tone.map(adjust)}
        {adjust(['highlights', 'Highlights', -1, 1])}
        {colorControl('highlightColor', 'Highlights color', '#808080')}
        {adjust(['shadows', 'Shadows', -1, 1])}
        {colorControl('shadowColor', 'Shadows color', '#808080')}
      </fieldset>
      <fieldset disabled={!canAdjust}><legend>Detail</legend>{texture.map(adjust)}
        <label className="live-media-grain-color">Colored grain
          <input type="checkbox" checked={adjustments.grainColored ?? false}
            data-help="Add independent color noise. Clear the checkbox for monochrome grain."
            onChange={event => updateAdjustments({ ...currentAdjustments(), grainColored: event.currentTarget.checked })} />
        </label>
      </fieldset>
      <fieldset disabled={!canAdjust}><legend>Lens</legend>{lens.map(adjust)}
        <label className="live-media-grain-color">Show distortion grid
          <input type="checkbox" checked={showLensGrid} onChange={event => setShowLensGrid(event.currentTarget.checked)} />
        </label>
      </fieldset>
      {boxes.map(({ key, name, first, last, firstLabel, lastLabel, color }) => <fieldset key={key} disabled={!canAdjust}>
        <legend>{name}</legend>
        {adjust([key, name + ' size', 0, .5])}
        <div className="live-media-box-sides">{([[first, firstLabel], [last, lastLabel]] as const).map(([side, label]) =>
          <label key={side}><input type="checkbox" aria-label={name + ' ' + label.toLowerCase()} checked={adjustments[side] !== false}
            onChange={event => updateAdjustments({ ...currentAdjustments(), [side]: event.currentTarget.checked })} />{label}</label>)}</div>
        {colorControl(color, name + ' color', '#000000')}
      </fieldset>)}
      {video && sourceAudio !== false && <fieldset disabled={!canAdjustVolume}><legend>Audio</legend>{adjust(['volume', 'Volume', 0, 2])}</fieldset>}
    </aside>
    {video && <EditorTimeline clips={displayClips} layout={layout} time={time} rate={rate}
      sourceDuration={showingRender ? renderedDuration : duration} src={src} playing={playing}
      selection={selection} setSelection={setSelection} recall={recall} canUndo={history.undo.length > 0} canRedo={history.redo.length > 0}
      hasAudio={showingRender ? undefined : sourceAudio} readOnly={showingRender} resultReady={!!rendered} rendering={rendering}
      seek={seek} scrubSource={scrubSource} pause={pause} playPause={playPause} onEdit={editClips}
      renderResult={() => void renderVideo()} showResult={() => showResult(!showingRender)} />}
  </div>;
}
