import { useEffect, useMemo, useRef, useState } from 'react';
import { Crop, RotateCcw } from 'lucide-react';
import { resetEditorControl } from './editor-reset';
import { useEditorEffects } from './live-editor-effects';
import { EditorMediaFrame } from './live-editor-framing';
import { EditorTimeline, type TimelineSelection } from './editor-timeline';
import { clampTime, clipEpsilon, sourceClips, sourcePosition, timelineLayout } from './editor-video-tracks';
import { requestPlaybackSource } from './media-playback';
import { videoFormat } from './video-player';
import type { AssetRef } from './project-api';
import type { MediaAdjustments, MediaRecipe, PublishEditor, TimelineClip } from './live-editor';

type NumericKey = Exclude<keyof MediaAdjustments, 'highlightColor' | 'shadowColor'>;
type Slider = [NumericKey, string, number, number];
const tone: Slider[] = [
  ['exposure', 'Exposure', -2, 2], ['contrast', 'Contrast', -.8, 1],
  ['saturation', 'Saturation', -1, 2], ['temperature', 'Temperature', -1, 1], ['tint', 'Tint', -1, 1],
];
const texture: Slider[] = [['vignette', 'Vignette', 0, 1], ['sharpen', 'Sharpen', 0, 1.5], ['grain', 'Grain', 0, 1]];
const unedited: MediaAdjustments = {};

export function MediaEditor({ projectId, nodeId, sourceId, asset, recipe, preview, publish, report }: {
  projectId: string; nodeId: string; sourceId: string; asset: AssetRef; recipe?: MediaRecipe; preview?: string;
  publish: PublishEditor; report: (message: string) => void;
}) {
  const [draft, setDraft] = useState(recipe ?? unedited);
  const [source, setSource] = useState<string>();
  const [rendered, setRendered] = useState(preview);
  const [rendering, setRendering] = useState(false);
  const [inspectResult, setInspectResult] = useState(false);
  const [framing, setFraming] = useState(false);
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
  const [history, setHistory] = useState<{ undo: TimelineClip[][]; redo: TimelineClip[][] }>({ undo: [], redo: [] });
  const sourceLength = useRef<number>(undefined);
  const player = useRef<HTMLVideoElement>(null);
  const audioPlayers = useRef<HTMLAudioElement[]>([]);
  const cursor = useRef(0);
  const draftRef = useRef(draft);
  const sent = useRef(draft);
  const publication = useRef<ReturnType<PublishEditor>>(undefined);
  const renderRequest = useRef(0);
  const sliderDrag = useRef<NumericKey>(undefined);
  const video = videoFormat(asset.format) ? asset.format : undefined;
  const reportRef = useRef(report);
  reportRef.current = report;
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
      } : () => api.viewerAsset(input);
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
    if (!video || !api) return;
    let active = true;
    const unsubscribe = api.onLiveEditorChanged?.((project, node) => {
      if (project !== projectId || node !== nodeId) return;
      void api.liveEditorOpen({ projectId, nodeId, versionId: asset.versionId }).then(reply => {
        if (active && reply.ok) setRendered(reply.value.preview ?? source);
      }).catch(() => {});
    });
    return () => { active = false; unsubscribe?.(); };
  }, [projectId, nodeId, asset.versionId, video, source]);

  function commit(recordHistory = true) {
    const next = draftRef.current;
    if (sent.current === next) return publication.current;
    if (video && duration && recordHistory) {
      const previous = sourceClips(sent.current, duration);
      setHistory(current => ({ undo: [...current.undo.slice(-99), previous], redo: [] }));
    }
    sent.current = next;
    if (!video) setRendered(undefined);
    publication.current = publish({ kind: 'media', recipe: next }).then(result => {
      if (!video && next === sent.current && result) setRendered(result.preview);
      return result;
    });
    return publication.current;
  }

  function change(next: MediaRecipe, publishNow = true, recordHistory = true) {
    draftRef.current = next;
    setDraft(next);
    setInspectResult(false);
    if (publishNow) commit(recordHistory);
  }

  function adjust([key, name, min, max]: Slider) {
    const initial = key === 'volume' ? 1 : 0;
    const value = adjustments[key] ?? initial;
    const finish = () => {
      if (sliderDrag.current !== key) return;
      sliderDrag.current = undefined;
      commit();
    };
    return <label key={key}>{name}
      <input type="range" className="comparison-slider" aria-label={name} value={value} min={min} max={max} step={.01}
        {...resetEditorControl(() => {
          sliderDrag.current = undefined;
          updateAdjustments({ ...currentAdjustments(), [key]: initial });
        })}
        onPointerDown={event => { if (event.button === 0) sliderDrag.current = key; }}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onBlur={finish}
        onChange={event => updateAdjustments({ ...currentAdjustments(), [key]: event.currentTarget.valueAsNumber }, sliderDrag.current !== key)} />
      <output>{Math.round(value * 100)}%</output>
    </label>;
  }

  const showingRender = Boolean(rendered && inspectResult);
  const src = showingRender ? rendered : source;
  const clips = useMemo(() => sourceClips(draft, duration), [draft, duration]);
  const output = useMemo(() => sourceClips(unedited, renderedDuration), [renderedDuration]);
  const displayClips = showingRender ? output : clips;
  const layout = useMemo(() => timelineLayout(sourceAudio === false
    ? displayClips.map(clip => ({ ...clip, audio: false })) : displayClips), [displayClips, sourceAudio]);
  const playhead = sourcePosition(layout, time);
  const adjustmentIndex = selection && clips[selection.index] ? selection.index : playhead?.segment.index ?? -1;
  const adjustmentClip = clips[adjustmentIndex];
  const volume = layout.items[adjustmentIndex]?.audioSpan?.volume;
  const adjustments = video ? { ...adjustmentClip?.adjustments, ...(volume === undefined ? {} : { volume }) } : draft;
  const previewClip = framing ? clips[adjustmentIndex] : scrubbedClip === undefined ? playhead?.clip : clips[scrubbedClip];
  const gap = Boolean(video && playhead && !previewClip);
  const previewAdjustments = showingRender ? unedited : video ? previewClip?.adjustments ?? unedited : draft;
  const effects = useEditorEffects(previewAdjustments);
  const canAdjust = !video || (!showingRender && adjustmentIndex >= 0 && !adjustmentClip?.videoHidden);
  const canAdjustVolume = !showingRender && adjustmentIndex >= 0 && volume !== undefined;

  useEffect(() => {
    if (player.current) {
      player.current.volume = Math.min(1, previewAdjustments.volume ?? 1);
      player.current.muted = !showingRender;
    }
  }, [previewAdjustments.volume, showingRender]);

  useEffect(() => {
    const element = player.current;
    if (!element || !playing || !layout.duration) return;
    let frame: number;
    let stopped = false;
    let point: ReturnType<typeof sourcePosition>;
    let startedAt: number;
    let startTime: number;
    const voices = showingRender ? [] : audioPlayers.current;
    const last = voices.map(() => -1);
    function syncAudio(seconds: number) {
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
    function startSegment(seconds: number) {
      point = sourcePosition(layout, seconds);
      startTime = seconds;
      startedAt = performance.now();
      syncAudio(seconds);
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
        startSegment(point.segment.end);
      } else {
        const time = Math.max(startTime, seconds);
        setPosition(time);
        syncAudio(time);
      }
      frame = requestAnimationFrame(update);
    }
    startSegment(cursor.current);
    frame = requestAnimationFrame(update);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      element.pause();
      for (const voice of voices) voice.pause();
    };
  }, [playing, layout, showingRender]);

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
  function editClips(next: TimelineClip[], recordHistory = true) {
    pause();
    change({ clips: next }, true, recordHistory);
    seek(cursor.current, timelineLayout(next));
  }

  function recall(forward: boolean) {
    const from = forward ? history.redo : history.undo;
    const next = from.at(-1);
    if (!next) return;
    const current = sourceClips(draftRef.current, duration);
    setHistory(forward ? { undo: [...history.undo, current], redo: from.slice(0, -1) }
      : { undo: from.slice(0, -1), redo: [...history.redo, current] });
    setSelection(undefined);
    editClips(next, false);
  }

  function currentAdjustments() {
    if (!video) return draftRef.current;
    const clip = sourceClips(draftRef.current, duration)[adjustmentIndex];
    return { ...clip?.adjustments, ...(clip?.audio && clip.audio.volume !== undefined ? { volume: clip.audio.volume } : {}) };
  }

  function showAdjustmentClip() {
    if (!video) return;
    pause();
    const clip = layout.items[adjustmentIndex];
    if (clip && !clip.videoHidden && (scrubbedClip ?? playhead?.segment.index) !== adjustmentIndex) scrubSource(adjustmentIndex, clip.start);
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

  return <div className={'live-media' + (video ? ' has-timeline' : '')}>
    <div className="live-media-workspace">
      {effects.definition}
      <EditorMediaFrame source={showingRender ? resultSize : sourceSize} draft={previewAdjustments}
        framing={framing && canAdjust} onDraft={updateAdjustments} onCommit={commit}
        onApply={() => { commit(); setFraming(false); }}>
        {src && (video ? <video ref={player} src={src} preload="metadata" playsInline
          style={{ filter: effects.filter, visibility: gap ? 'hidden' : undefined }}
          onLoadedMetadata={event => {
            const element = event.currentTarget;
            if (showingRender) setRenderedDuration(Number.isFinite(element.duration) ? element.duration : 0);
            else setDuration(sourceLength.current ?? (Number.isFinite(element.duration) ? element.duration : 0));
            (showingRender ? setResultSize : setSourceSize)({ width: element.videoWidth, height: element.videoHeight });
            element.volume = Math.min(1, previewAdjustments.volume ?? 1);
            setPosition(0);
          }}
          onError={() => report('This video preview could not be played.')} />
          : <img src={src} alt={asset.name} draggable={false} style={{ filter: effects.filter }}
            onLoad={event => setSourceSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => report('This image preview could not be opened.')} />)}
        {gap && <div className="live-media-gap" aria-hidden="true" />}
      </EditorMediaFrame>
      {!src && <p className="live-media-loading" role="status">Preparing preview…</p>}
    </div>
    <aside className="live-media-controls" aria-label="Adjustments">
      {video && canAdjust && <output className="live-media-clip-label" aria-label="Clip receiving adjustments">
        Clip {String(adjustmentIndex + 1).padStart(2, '0')}
      </output>}
      <div className="live-media-actions">
        <button type="button" disabled={!sourceSize || !canAdjust} aria-pressed={framing && canAdjust}
          onClick={() => { showAdjustmentClip(); setFraming(!framing); }}>
          <Crop size={14} /> Crop &amp; rotate
        </button>
        <button type="button" disabled={!canAdjust || !Object.keys(adjustments).length} onClick={() => {
          updateAdjustments(unedited);
        }}><RotateCcw size={14} /> Reset edits</button>
      </div>
      <fieldset disabled={!canAdjust}><legend>Tone</legend>{tone.map(adjust)}
        {adjust(['highlights', 'Highlights', -1, 1])}
        <label>Highlights color<input type="color" value={adjustments.highlightColor ?? '#808080'}
          onChange={event => updateAdjustments({ ...currentAdjustments(), highlightColor: event.currentTarget.value })} /></label>
        {adjust(['shadows', 'Shadows', -1, 1])}
        <label>Shadows color<input type="color" value={adjustments.shadowColor ?? '#808080'}
          onChange={event => updateAdjustments({ ...currentAdjustments(), shadowColor: event.currentTarget.value })} /></label>
      </fieldset>
      <fieldset disabled={!canAdjust}><legend>Detail</legend>{texture.map(adjust)}</fieldset>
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
