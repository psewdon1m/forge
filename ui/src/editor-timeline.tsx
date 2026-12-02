import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { ArrowUpDown, AudioLines, Film, Link2, Magnet, Minus, MousePointer2, MoveHorizontal, Pause, Play, Plus, Redo2, Scissors,
  ScanLine, Trash2, Undo2, VolumeX } from 'lucide-react';
import { waveformPath, useMediaWaveformState } from './media-controls';
import { timelineLayout as placeClips } from '../../apps/desktop/editor-timeline-placement.mjs';
import { useEditorFilmstrip } from './editor-filmstrip';
import { clampTime, clipEpsilon, clipTrack, editorTimecode, laneSpan, maxEditorClips, moveTimelineClip,
  positionedClip, sourcePosition, spanEnd, splitPositionedClip, timelineLayout } from './editor-video-tracks';
import type { TimelineClip } from './live-editor';
import './editor-timeline.css';

type Lane = 'video' | 'audio';
export type TimelineSelection = { index: number; lane: Lane };
type Tool = 'select' | 'trim' | 'blade';
type Layout = ReturnType<typeof timelineLayout>;
type Gesture = {
  kind: 'seek' | 'pan' | 'trim' | 'clip'; id: number; x: number; scroll: number;
  index?: number; edge?: 'start' | 'end'; base?: TimelineClip[]; playhead?: number; clickTime?: number; startY?: number;
  lane?: Lane;
};

const videoTracks = [3, 2, 1] as const;
const audioTracks = [1, 2] as const;
const tools = [['select', 'Select (A)', MousePointer2], ['trim', 'Trim (T)', MoveHorizontal], ['blade', 'Blade (B)', Scissors]] as const;
const toPercent = (value: number, total: number) => (100 * value / (total || 1)) + '%';
const sameCut = (a: number, b: number) => Math.abs(a - b) < clipEpsilon;

function trackAt(target: Element | null, lane: Lane) {
  const row = target?.closest<HTMLElement>('.editor-timeline-lane[data-lane="' + lane + '"]');
  return Number(row?.dataset.track) || undefined;
}

function visibleTicks(duration: number, width: number, scroll: number, area: number, rate: number) {
  if (!duration || !width) return [];
  const target = duration * 84 / width;
  const base = 10 ** Math.floor(Math.log10(target));
  const rough = ([1, 2, 5, 10].find(step => step * base >= target) ?? 10) * base;
  const step = Math.max(1, Math.ceil(rough * rate - clipEpsilon)) / rate;
  const start = Math.max(0, Math.floor(scroll / width * duration / step) - 1);
  const end = Math.min(Math.floor(duration / step + clipEpsilon), Math.ceil((scroll + area) / width * duration / step) + 1);
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => (start + i) * step);
}

const TimelineLanes = memo(function TimelineLanes({ layout, rail, strip, waveform, waveformId, sourceDuration, selection, linked, audio }: {
  layout: Pick<Layout, 'items' | 'duration'>; strip: ReturnType<typeof useEditorFilmstrip>; waveform?: string; waveformId: string; sourceDuration: number;
  rail: number; selection?: TimelineSelection; linked: boolean; audio: boolean;
}) {
  return <>
    {videoTracks.map(track => <div key={track} className="editor-timeline-lane" data-lane="video" data-track={track} data-video-track={track}
      role="group" aria-label={'Video track ' + track}>
      {layout.items.map((clip, index) => {
        if (clip.videoHidden || clipTrack(clip) !== track) return null;
        const length = clip.end - clip.start;
        const examples = strip?.filter(sample => sample.time > clip.start && sample.time < clip.end);
        const first = strip?.filter(sample => sample.time <= clip.start).at(-1);
        const thumbs = first ? [first, ...(examples ?? [])] : examples;
        return <div key={index} className="editor-timeline-clip" data-clip={index} data-lane="video"
          data-selected={selection?.index === index && (linked || selection.lane === 'video')}
          aria-label={'Video clip ' + (index + 1)}
          style={{ left: toPercent(clip.offset, rail), width: toPercent(length, rail) }}>
          <div className="editor-timeline-filmstrip">{thumbs?.map(shot =>
            <img key={shot.time} src={shot.url} alt="" draggable={false} />)}</div>
          <span>{String(index + 1).padStart(2, '0')}</span>
          <i data-edge="start" aria-hidden="true" /><i data-edge="end" aria-hidden="true" />
        </div>;
      })}
    </div>)}
    {audio && waveform && <svg width="0" height="0" aria-hidden="true" className="editor-timeline-waveform-source"><defs>
      <path id={waveformId} d={waveform} />
    </defs></svg>}
    {audioTracks.map(track => <div key={track} className="editor-timeline-lane" data-lane="audio" data-track={track}
      role="group" aria-label={'Audio track ' + track}>
      {audio && layout.items.map((item, index) => {
        const clip = item.audioSpan;
        if (clip?.track !== track) return null;
        const length = clip.end - clip.start;
        return <div key={index} className="editor-timeline-clip" data-clip={index} data-lane="audio"
          data-selected={selection?.index === index && (linked || selection.lane === 'audio')} data-muted={!!clip.muted}
          aria-label={'Audio clip ' + (index + 1)}
          style={{ left: toPercent(clip.offset, rail), width: toPercent(length, rail) }}>
          {waveform && <svg viewBox={String(1000 * clip.start / sourceDuration) + ' 0 ' + (1000 * length / sourceDuration) + ' 100'}
            preserveAspectRatio="none" aria-hidden="true"><use href={'#' + waveformId} /></svg>}
          {clip.muted && <VolumeX size={14} aria-hidden="true" />}
          <i data-edge="start" aria-hidden="true" /><i data-edge="end" aria-hidden="true" />
        </div>;
      })}
    </div>)}
  </>;
});

export function EditorTimeline({ clips, layout, time, rate, sourceDuration, src, playing, readOnly, resultReady, rendering,
  hasAudio, seek, scrubSource, playPause, pause, onEdit, renderResult, showResult, selection, setSelection, recall, canUndo, canRedo }: {
  clips: TimelineClip[]; layout: Layout; time: number; rate: number; sourceDuration: number; src?: string;
  playing: boolean; readOnly: boolean; resultReady: boolean; hasAudio?: boolean; seek: (seconds: number) => void;
  scrubSource: (index: number, seconds: number) => void; playPause: () => void; pause: () => void;
  onEdit: (clips: TimelineClip[]) => void; renderResult: () => void; showResult: () => void; rendering: boolean;
  selection?: TimelineSelection; setSelection: (selection?: TimelineSelection) => void;
  recall: (forward: boolean) => void; canUndo: boolean; canRedo: boolean;
}) {
  const [tool, setTool] = useState<Tool>('select');
  const [transportActivatedBySpace, setTransportActivatedBySpace] = useState(false);
  const [snap, setSnap] = useState(true);
  const [linked, setLinked] = useState(true);
  const [dragClips, setDragClips] = useState<TimelineClip[]>();
  const [area, setArea] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [scroll, setScroll] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>(undefined);
  const draft = useRef<TimelineClip[]>(undefined);
  const draftIndex = useRef<number>(undefined);
  const pendingScroll = useRef<number>(undefined);
  const lastPan = useRef(-Infinity);
  const audioSample = useMediaWaveformState(hasAudio === false ? undefined : src);
  const audio = hasAudio ?? Boolean(audioSample);
  const waveform = useMemo(() => audioSample?.peaks && waveformPath(audioSample.peaks), [audioSample]);
  const waveformId = useId();
  const strip = useEditorFilmstrip(src, sourceDuration);
  const working = useMemo(() => dragClips ? placeClips(dragClips) : layout, [dragClips, layout]);
  const shownSelection = useMemo(() => readOnly ? undefined : dragClips && selection
    ? { ...selection, index: draftIndex.current ?? selection.index } : selection, [readOnly, dragClips, selection]);
  const pixels = Math.min(2_000_000, area * zoom);
  const duration = working.duration;
  const rail = Math.max(layout.duration / Math.min(1, zoom), duration);
  const railWidth = layout.duration ? pixels * rail / layout.duration : pixels;
  const shownTime = clampTime(time, duration);
  const frameCount = Math.max(0, Math.ceil(duration * rate - .001));
  const currentFrame = Math.min(frameCount, Math.floor(shownTime * rate + .001) + 1);
  const selected = selection && clips[selection.index];
  const selectedItem = selection && layout.items[selection.index];
  const videoCount = clips.filter(clip => !clip.videoHidden).length;
  const canRemove = !readOnly && !!selected && (selection?.lane === 'audio' && !linked || selected.videoHidden || videoCount > 1);
  const ticks = visibleTicks(rail, railWidth, scroll, area, rate);

  function zoomAt(next: number, anchor: number) {
    const element = viewport.current;
    if (!element || !duration) return;
    const width = Math.max(1, element.clientWidth);
    const old = Math.min(2_000_000, width * zoom);
    const ratio = (element.scrollLeft + anchor) / old;
    const factor = Math.max(.125, Math.min(next, Math.max(12, duration * rate * 10 / width), 2_000_000 / width));
    pendingScroll.current = factor <= 1 ? 0 : ratio * width * factor - anchor;
    if (factor === zoom) element.scrollLeft = pendingScroll.current;
    else setZoom(factor);
  }

  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  wheel.current = event => {
    const element = viewport.current;
    if (!element || (!event.deltaY && !event.deltaX)) return;
    event.preventDefault();
    event.stopPropagation();
    lastPan.current = performance.now();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? area : 1;
    if (event.ctrlKey || (event.altKey && !event.shiftKey)) {
      zoomAt(zoom * Math.exp(-(event.deltaY || event.deltaX) * unit * .0022), event.clientX - element.getBoundingClientRect().left);
    } else {
      element.scrollLeft += (event.deltaX || event.deltaY) * unit;
    }
  };
  useEffect(() => {
    const element = viewport.current!;
    const resize = new ResizeObserver(() => setArea(Math.max(1, element.clientWidth)));
    const handle = (event: WheelEvent) => wheel.current(event);
    resize.observe(element);
    element.addEventListener('wheel', handle, { passive: false });
    return () => { resize.disconnect(); element.removeEventListener('wheel', handle); };
  }, []);
  useLayoutEffect(() => {
    if (pendingScroll.current === undefined || !viewport.current) return;
    viewport.current.scrollLeft = pendingScroll.current;
    pendingScroll.current = undefined;
  }, [zoom, pixels]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !playing || !duration || performance.now() - lastPan.current < 900) return;
    const x = railWidth * shownTime / rail;
    if (x < element.scrollLeft || x > element.scrollLeft + element.clientWidth) element.scrollLeft = x - 16;
  }, [playing, duration, railWidth, rail, shownTime]);

  const boundaries = [...new Set(layout.items.flatMap(item => [laneSpan(item, 'video'), audio ? item.audioSpan : undefined]
    .flatMap(span => span ? [span.offset, spanEnd(span)] : [])))].sort((a, b) => a - b);

  function editPoint(time: number, bounds = boundaries, snapToPlayhead = false) {
    if (snap) {
      const all = snapToPlayhead ? [...bounds, Math.min(layout.duration, shownTime)] : bounds;
      const nearest = all.reduce((best, point) => Math.abs(time - point) < Math.abs(time - best) ? point : best, Infinity);
      if (Math.abs(time - nearest) * pixels / (duration || 1) <= 8) return nearest;
    }
    return Math.round(time * rate) / rate;
  }

  function split(index: number, position: number, lane: Lane = 'video') {
    const clip = clips[index];
    const item = layout.items[index];
    const span = laneSpan(item, lane);
    if (!span || position - span.offset < .5 / rate || spanEnd(span) - position < .5 / rate) return;
    if (clip.at !== undefined || clip.audio !== undefined || !linked || lane === 'audio') {
      const placed = layout.items.map(positionedClip);
      const parts = splitPositionedClip(item, position, lane, linked);
      if (placed.length - 1 + parts.length > maxEditorClips) return;
      placed.splice(index, 1, ...parts);
      onEdit(placed);
      setSelection({ index: index + parts.length - 1, lane });
      seek(position);
      return;
    }
    const offset = item.offset;
    const start = Math.round((clip.start + position - offset) * rate) / rate;
    if (clips.length >= maxEditorClips || start < clip.start + .5 / rate || start > clip.end - .5 / rate) return;
    const second = { ...clip, start, ...(clip.at === undefined ? {} : { at: offset + (start - clip.start) }) };
    onEdit(clips.flatMap((item, i) => i === index ? [{ ...item, end: start }, second] : [item]));
    setSelection({ index: index + 1, lane: 'video' });
    seek(offset + (start - clip.start));
  }

  function mute() {
    if (!selected || !selection || !selectedItem?.audioSpan || readOnly) return;
    const muted = !selectedItem.audioSpan.muted;
    onEdit(clips.map((clip, i) => i !== selection.index ? clip
      : clip.audio ? { ...clip, audio: { ...clip.audio, muted } } : { ...clip, muted }));
  }

  function remove() {
    if (!canRemove || !selection) return;
    const index = selection.index;
    const next = linked || selected?.videoHidden
      ? clips.filter((_, i) => i !== index)
      : selection.lane === 'audio' ? clips.map((clip, i) => i === index ? { ...clip, audio: false as const } : clip)
      : layout.items.map((item, i) => i === index ? { ...positionedClip(item), videoHidden: true } : positionedClip(item))
        .filter(clip => !clip.videoHidden || clip.audio);
    setSelection(undefined);
    onEdit(next);
  }

  function clearAudioTrack(track: number) {
    setSelection(undefined);
    onEdit(clips.map((clip, index) => layout.items[index].audioSpan?.track === track
      ? { ...clip, audio: false as const } : clip).filter(clip => !clip.videoHidden || clip.audio));
  }

  function moveSelectedToTrack() {
    if (!selection || !selectedSpan || readOnly) return;
    const next = placeClip(selection.index, selection.lane, nextTrack, selectedSpan.offset);
    if (next) { onEdit(next.clips); setSelection({ index: next.index, lane: selection.lane }); }
  }

  const selectedSpan = selectedItem && selection && laneSpan(selectedItem, selection.lane);
  const nextTrack = selectedSpan ? selectedSpan.track % (selection?.lane === 'audio' ? 2 : 3) + 1 : 2;

  function placeClip(index: number, lane: Lane, track: number, wanted: number) {
    const span = laneSpan(layout.items[index], lane);
    if (!span) return;
    if (lane === 'video' && track !== span.track && sameCut(wanted, span.offset) && !layout.items.some((item, i) => {
      const other = laneSpan(item, 'video');
      return i !== index && other?.track === track && other.offset < spanEnd(span) - clipEpsilon &&
        spanEnd(other) > span.offset + clipEpsilon;
    })) {
      return { index, clips: clips.map((clip, i) => i === index ? { ...clip, track: track as TimelineClip['track'] } : clip) };
    }
    return moveTimelineClip(layout, index, lane, track, wanted, linked && audio);
  }

  function position(event: PointerEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    return (element.scrollLeft + event.clientX - element.getBoundingClientRect().left) / railWidth * rail;
  }

  function seekInClip(index: number, position: number, lane: Lane) {
    const clip = laneSpan(layout.items[index], lane);
    if (!clip) return;
    const lastFrame = clip.offset + Math.max(0, clip.end - clip.start - 1 / rate);
    seek(Math.max(clip.offset, Math.min(lastFrame, editPoint(position))));
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!duration || event.button !== 0 && event.button !== 1) return;
    const element = event.currentTarget;
    const x = event.clientX;
    const scroll = element.scrollLeft;
    const target = event.target instanceof Element ? event.target : undefined;
    const card = target?.closest<HTMLElement>('[data-clip]');
    const index = Number(card?.dataset.clip);
    const lane = card?.dataset.lane === 'audio' ? 'audio' : 'video';
    const grip = target?.closest<HTMLElement>('[data-edge]')?.dataset.edge as 'start' | 'end' | undefined;
    const bounds = card?.getBoundingClientRect();
    const edge = grip ?? (tool === 'trim' && bounds ? x < bounds.left + bounds.width / 2 ? 'start' : 'end' : undefined);
    event.preventDefault();
    element.focus({ preventScroll: true });
    if (event.button === 1) {
      gesture.current = { kind: 'pan', id: event.pointerId, x, scroll };
      element.setPointerCapture(event.pointerId);
      return;
    }
    pause();
    if (card && !readOnly) {
      setSelection({ index, lane });
      if (tool === 'blade') {
        split(index, editPoint(position(event), undefined, true), lane);
        return;
      }
      if (edge) {
        gesture.current = { kind: 'trim', id: event.pointerId, x, scroll, index, edge, base: clips,
          playhead: sourcePosition(layout, time)?.source, lane };
        element.setPointerCapture(event.pointerId);
        return;
      }
      if (tool === 'select') {
        gesture.current = { kind: 'clip', id: event.pointerId, x, scroll, index, base: clips,
          clickTime: position(event), startY: event.clientY, lane };
        element.setPointerCapture(event.pointerId);
        return;
      }
    } else if (!card) setSelection(undefined);
    gesture.current = { kind: 'seek', id: event.pointerId, x, scroll };
    element.setPointerCapture(event.pointerId);
    if (card && !readOnly) seekInClip(index, position(event), lane);
    else seek(clampTime(editPoint(position(event)), duration));
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    if (active.kind === 'pan') {
      lastPan.current = performance.now();
      event.currentTarget.scrollLeft = active.scroll - (event.clientX - active.x);
    } else if (active.kind === 'seek') seek(clampTime(editPoint(position(event)), duration));
    else if (active.kind === 'clip' && active.lane && active.index !== undefined) {
      const index = active.index;
      const target = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
      const clip = laneSpan(layout.items[index], active.lane);
      const track = trackAt(target, active.lane);
      const dx = event.clientX - active.x + event.currentTarget.scrollLeft - active.scroll;
      const dy = event.clientY - (active.startY ?? event.clientY);
      if (!clip || !track || Math.hypot(dx, dy) <= 4) {
        draft.current = undefined;
        setDragClips(undefined);
      } else {
        const length = clip.end - clip.start;
        const offsets = layout.items.flatMap((item, i) => {
          if (i === index) return [];
          const span = laneSpan(item, active.lane!);
          if (!span) return [];
          const end = spanEnd(span);
          return [span.offset, end, span.offset - length, end - length];
        });
        const wanted = Math.abs(dx) <= 4 ? clip.offset
          : editPoint(clip.offset + dx / pixels * layout.duration, [0, shownTime - length, ...offsets], true);
        const next = placeClip(index, active.lane, track, wanted);
        draft.current = next?.clips;
        draftIndex.current = next?.index;
        setDragClips(draft.current);
      }
    } else if (active.base && active.index !== undefined && active.edge && active.lane) {
      const { index, edge, base, lane } = active;
      const item = layout.items[index];
      const clip = laneSpan(item, lane);
      if (!clip) return;
      const pairLane = lane === 'video' ? 'audio' : 'video';
      const paired = linked && audio ? laneSpan(item, pairLane) : undefined;
      const delta = (event.clientX - active.x + event.currentTarget.scrollLeft - active.scroll) / pixels * layout.duration;
      const start = edge === 'start';
      const positioned = lane === 'audio' || item.at !== undefined || item.audio !== undefined || !linked && audio;
      function bounds(span: NonNullable<typeof clip>, lane: Lane) {
        const siblings = layout.items.flatMap((item, i) => {
          const other = i === index ? undefined : laneSpan(item, lane);
          return other?.track === span.track ? [other] : [];
        });
        const previous = Math.max(0, ...siblings.map(spanEnd).filter(end => end <= span.offset + clipEpsilon));
        const following = Math.min(Infinity, ...siblings.map(item => item.offset).filter(at => at >= spanEnd(span) - clipEpsilon));
        return start ? [Math.max(-span.start, previous - span.offset), span.end - span.start - 1 / rate]
          : [span.start + 1 / rate - span.end, Math.min(sourceDuration - span.end, following - spanEnd(span))];
      }
      const [low, high] = positioned ? bounds(clip, lane) : start
        ? [(base[index - 1]?.end ?? 0) - clip.start, clip.end - clip.start - 1 / rate]
        : [clip.start + 1 / rate - clip.end, (base[index + 1]?.start ?? sourceDuration) - clip.end];
      const [pairLow, pairHigh] = positioned && paired ? bounds(paired, pairLane) : [-Infinity, Infinity];
      const min = clip[edge] + Math.max(low, pairLow);
      const max = clip[edge] + Math.min(high, pairHigh);
      if (max < min) return;
      const cursor = clip[edge] + delta;
      const candidates = [0, sourceDuration, min, max];
      if (active.playhead !== undefined && active.playhead >= min && active.playhead <= max) candidates.push(active.playhead);
      const nearest = candidates.reduce((best, point) => Math.abs(point - cursor) < Math.abs(best - cursor) ? point : best, Infinity);
      const value = snap && Math.abs(cursor - nearest) * pixels / layout.duration <= 8 ? nearest : Math.round(cursor * rate) / rate;
      const bound = Math.min(max, Math.max(min, value));
      if (sameCut(clip[edge], bound)) {
        draft.current = undefined;
        setDragClips(undefined);
        return;
      }
      if (!positioned) draft.current = base.map((clip, i) => i === index ? { ...clip, [edge]: bound } : clip);
      else {
        const difference = bound - clip[edge];
        const apply = <T extends { start: number; end: number; at?: number }>(part: T) => ({
          ...part, [edge]: part[edge] + difference, ...(start && { at: Math.max(0, (part.at ?? item.offset) + difference) }),
        });
        draft.current = layout.items.map((part, i) => {
          const placed = positionedClip(part);
          if (i !== index) return placed;
          const video = lane === 'video' || paired && pairLane === 'video' ? apply(placed) : placed;
          return { ...video, audio: placed.audio && (lane === 'audio' || paired && pairLane === 'audio') ? apply(placed.audio) : placed.audio };
        });
      }
      setDragClips(draft.current);
      if (lane === 'video') scrubSource(index, start ? bound : Math.max(clip.start, bound - .5 / rate));
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>, accept: boolean) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = undefined;
    if (active.kind !== 'trim' && active.kind !== 'clip') return;
    const next = draft.current;
    const index = draftIndex.current;
    draft.current = undefined;
    draftIndex.current = undefined;
    setDragClips(undefined);
    if (!accept) return;
    if (active.kind === 'clip' && active.index !== undefined && active.lane) {
      const target = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
      if (trackAt(target, active.lane) && next && index !== undefined) {
        onEdit(next);
        setSelection({ index, lane: active.lane });
      }
      else if (active.clickTime !== undefined && Math.hypot(event.clientX - active.x, event.clientY - (active.startY ?? event.clientY)) <= 4 &&
          target?.closest('[data-clip]')?.getAttribute('data-clip') === String(active.index)) {
        seekInClip(active.index, active.clickTime, active.lane);
      }
    } else if (next) onEdit(next);
  }

  function shortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    const direction = key === 'arrowleft' ? -1 : 1;
    if (command && key === 'b' && !readOnly) {
      const index = sourcePosition(layout, shownTime)?.segment.index;
      if (index !== undefined) { pause(); split(index, shownTime); }
    }
    else if (event.code === 'Space') playPause();
    else if (key === '+' || key === '=') zoomAt(zoom * 1.5, area / 2);
    else if (key === '-') zoomAt(zoom / 1.5, area / 2);
    else if (key === 'z' && event.shiftKey && !command) zoomAt(1, 0);
    else if (key === 'home' || key === 'end') { pause(); seek(key === 'home' ? 0 : duration); }
    else if (key === 'arrowleft' || key === 'arrowright') { pause(); seek(clampTime(shownTime + direction / rate, duration)); }
    else if (key === 'arrowup' || key === 'arrowdown') {
      const points = boundaries;
      pause();
      seek(key === 'arrowup' ? points.filter(point => point < shownTime - clipEpsilon).at(-1) ?? 0 :
        points.find(point => point > shownTime + clipEpsilon) ?? duration);
    } else if (!readOnly && (key === 'delete' || key === 'backspace')) remove();
    else if (!readOnly && key === 'n') setSnap(!snap);
    else if (!readOnly && ['a', 'b', 't'].includes(key)) setTool(key === 'a' ? 'select' : key === 'b' ? 'blade' : 'trim');
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return <section className="editor-timeline" aria-label="Video timeline">
    <div className="editor-timeline-toolbar">
      <div className="editor-timeline-transport">
        <button type="button" aria-label={playing ? 'Pause preview' : 'Play preview'} disabled={!duration}
          data-space-activated={transportActivatedBySpace || undefined}
          onKeyDown={event => { if (event.code === 'Space') setTransportActivatedBySpace(true); }}
          onBlur={() => setTransportActivatedBySpace(false)} onClick={playPause}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
        <output aria-label="Timeline timecode">{editorTimecode(shownTime, rate)} <small>/ {editorTimecode(duration, rate)}</small></output>
        <output className="editor-timeline-frames" aria-label="Timeline frame counter" aria-live="off">
          Frame {currentFrame} <small>/ {frameCount}</small>
        </output>
      </div>
      <div className="editor-timeline-tools" role="group" aria-label="Editing tools">
        {tools.map(([value, title, Icon]) => <button type="button" key={value} aria-label={title}
          aria-pressed={tool === value} disabled={readOnly || !duration} onClick={() => { setTool(value); viewport.current?.focus(); }}>
          <Icon size={17} />
        </button>)}
        <button type="button" aria-label="Snapping (N)" aria-pressed={snap} disabled={readOnly} onClick={() => setSnap(!snap)}><Magnet size={16} /></button>
        <button type="button" aria-label="Linked selection" aria-pressed={linked} disabled={readOnly || !audio} onClick={() => setLinked(!linked)}><Link2 size={16} /></button>
        <button type="button" aria-label={'Move selected clip to ' + (selection?.lane === 'audio' ? 'Audio ' : 'Video ') + nextTrack}
          data-help="Move the selected clip to the next track."
          disabled={readOnly || !selectedSpan} onClick={moveSelectedToTrack}><ArrowUpDown size={16} /></button>
        <button type="button" aria-label="Mute selected clip" aria-pressed={!!selectedItem?.audioSpan?.muted && !readOnly}
          disabled={readOnly || !audio || !selectedItem?.audioSpan} onClick={mute}><VolumeX size={16} /></button>
        <button type="button" aria-label="Remove selection (Delete)" disabled={!canRemove} onClick={remove}><Trash2 size={16} /></button>
        <button type="button" aria-label="Undo timeline edit" disabled={readOnly || !canUndo} onClick={() => recall(false)}><Undo2 size={16} /></button>
        <button type="button" aria-label="Redo timeline edit" disabled={readOnly || !canRedo} onClick={() => recall(true)}><Redo2 size={16} /></button>
      </div>
      <div className="editor-timeline-zoom" role="group" aria-label="Timeline zoom controls">
        <button type="button" aria-label="Zoom out timeline" disabled={!duration || zoom === .125} onClick={() => zoomAt(zoom / 1.5, area / 2)}><Minus size={15} /></button>
        <button type="button" aria-label="Fit timeline (Shift+Z)" disabled={!duration} onClick={() => zoomAt(1, 0)}><ScanLine size={15} /></button>
        <button type="button" aria-label="Zoom in timeline" disabled={!duration} onClick={() => zoomAt(zoom * 1.5, area / 2)}><Plus size={15} /></button>
        {resultReady && <button type="button" className="editor-timeline-result" aria-pressed={readOnly}
          onClick={showResult}>{readOnly ? 'Edit clips' : 'Last render'}</button>}
        <button type="button" className="editor-timeline-result" aria-label="Render" aria-busy={rendering}
          onKeyDown={event => {
            if (event.code !== 'Space') return;
            event.preventDefault();
            if (!event.repeat) playPause();
          }}
          onClick={renderResult}>{rendering ? 'Rendering…' : 'Render'}</button>
      </div>
    </div>
    <div className="editor-timeline-body">
      <div className="editor-timeline-labels"><span>Tracks</span>
        {videoTracks.map(track => <span key={track} className="editor-timeline-video-label"><Film size={14} /> V{track}</span>)}
        {audioTracks.map(track => <span key={track} className="editor-timeline-audio-label"><AudioLines size={14} /> A{track}
          <button type="button" className="editor-timeline-clear" aria-label={'Clear audio track ' + track}
            disabled={readOnly || !audio || !layout.items.some(item => item.audioSpan?.track === track)}
            onClick={() => clearAudioTrack(track)}><Trash2 size={13} /></button>
        </span>)}
      </div>
      <div ref={viewport} tabIndex={0} className="editor-timeline-viewport" aria-label="Timeline ruler and tracks"
        data-help="Click the ruler to seek. Shift + wheel pans without moving the playhead. Ctrl + wheel zooms at the pointer."
        data-tool={readOnly ? 'select' : tool} data-read-only={readOnly} data-linked={linked} data-moving={!!dragClips} onKeyDown={shortcut}
        onScroll={event => setScroll(event.currentTarget.scrollLeft)}
        onPointerDown={begin} onPointerMove={move}
        onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={event => finish(event, false)}>
        <div className="editor-timeline-content" style={{ width: railWidth }}>
          <div className="editor-timeline-ruler" aria-label="Timeline ruler">
            {ticks.map(tick => <span key={tick} style={{ left: toPercent(tick, rail) }}>{editorTimecode(tick, rate)}</span>)}
          </div>
          <TimelineLanes layout={working} rail={rail} strip={strip} waveform={waveform} waveformId={waveformId} sourceDuration={sourceDuration}
            selection={shownSelection} linked={linked} audio={audio} />
          {duration > 0 && <div className="editor-timeline-playhead" aria-hidden="true" style={{ left: Math.max(1, railWidth * shownTime / rail) }} />}
        </div>
      </div>
    </div>
  </section>;
}
