import type { AudioClip, MediaAdjustments, MediaRecipe, TimelineClip } from './live-editor';
import { clipEpsilon, clipTrack, timelineLayout as placeClips, timelineSegments } from '../../apps/desktop/editor-timeline-placement.mjs';

export const maxEditorClips = 96;
export { clipEpsilon, clipTrack };
export const clampTime = (value: number, end: number) => Math.max(0, Math.min(end, value));

export function sourceClips(recipe: MediaRecipe, duration: number): TimelineClip[] {
  if (!(duration > 0)) return [];
  const { clips, start: trimStart, end: trimEnd, cutStart, cutEnd, ...adjustments } = recipe;
  const inherited: MediaAdjustments | undefined = Object.keys(adjustments).length ? adjustments : undefined;
  if (clips) return clips
    .filter(clip => clip.start < duration)
    .map(clip => clip.end <= duration && (!inherited || clip.adjustments)
      ? clip : { ...clip, end: Math.min(clip.end, duration), adjustments: clip.adjustments ?? inherited });
  const start = clampTime(trimStart ?? 0, duration);
  const end = clampTime(trimEnd ?? duration, duration);
  if (end <= start) return [];
  if (cutStart !== undefined && cutEnd !== undefined && start < cutStart && cutStart < cutEnd && cutEnd < end) {
    return [{ start, end: cutStart, adjustments: inherited }, { start: cutEnd, end, adjustments: inherited }];
  }
  return [{ start, end, adjustments: inherited }];
}

export function timelineLayout(clips: TimelineClip[]) {
  const layout = placeClips(clips);
  return { ...layout, segments: timelineSegments(layout),
    sound: [timelineSegments(layout, 1), timelineSegments(layout, 2)] as const };
}

export function sourcePosition({ items, segments, duration }: ReturnType<typeof timelineLayout>, time: number) {
  const second = clampTime(time, duration);
  const segment = segments.find(segment => second < segment.end - clipEpsilon) ?? segments.at(-1);
  if (!segment) return;
  const clip = segment.index === undefined ? undefined : items[segment.index];
  const source = clip && Math.min(clip.end, clip.start + Math.max(0, second - clip.offset));
  return { segment, clip, source };
}

type Layout = ReturnType<typeof timelineLayout>;
type Item = Layout['items'][number];
export type TimelineLane = 'video' | 'audio';
type Span = { start: number; end: number; offset: number; track: number };
export const spanEnd = (span: Span) => span.offset + (span.end - span.start);

export function laneSpan(item: Item, lane: TimelineLane): Span | undefined {
  if (lane === 'audio') return item.audioSpan;
  if (!item.videoHidden) return { start: item.start, end: item.end, offset: item.offset, track: clipTrack(item) };
}

export function positionedClip(item: Item): TimelineClip {
  const { offset: at, audioSpan, ...clip } = item;
  if (!audioSpan) return { ...clip, at, audio: false };
  const { offset, ...audio } = audioSpan;
  return { ...clip, at, audio: { ...audio, at: offset } };
}

function keepOutside<T extends Span>(clip: T | undefined, covering: Span | undefined): T[] {
  if (!clip) return [];
  if (!covering || clip.track !== covering.track || covering.offset >= spanEnd(clip) - clipEpsilon ||
      spanEnd(covering) <= clip.offset + clipEpsilon) return [clip];
  const right = spanEnd(covering);
  return [
    ...(covering.offset - clip.offset > clipEpsilon ? [{ ...clip, end: clip.start + (covering.offset - clip.offset) }] : []),
    ...(spanEnd(clip) - right > clipEpsilon ? [{ ...clip, start: clip.start + (right - clip.offset), offset: right }] : []),
  ];
}

function asAudio(audio?: Item['audioSpan']): AudioClip | false {
  if (!audio) return false;
  const { offset, ...clip } = audio;
  return { ...clip, at: offset };
}

function assemble(clip: TimelineClip, video: Span[], sound: NonNullable<Item['audioSpan']>[]) {
  // Keep the audio and video fragments grouped when they represent the same remaining section.
  const rest = [...sound];
  const result: TimelineClip[] = video.map((span, index) => {
    const match = rest.findIndex(audio => Math.abs(audio.offset - span.offset) < clipEpsilon &&
      Math.abs(spanEnd(audio) - spanEnd(span)) < clipEpsilon &&
      Math.abs(audio.start - span.start) < clipEpsilon);
    const independent = video.length === 1 && rest.length === 1 && index === 0;
    const audio = match >= 0 ? rest.splice(match, 1)[0] : independent ? rest.shift() : undefined;
    return { ...clip, start: span.start, end: span.end, at: span.offset,
      track: span.track as TimelineClip['track'], videoHidden: false, audio: asAudio(audio) };
  });
  for (const audio of rest) result.push({ ...clip, at: clip.at ?? audio.offset, videoHidden: true, audio: asAudio(audio) });
  return result;
}

export function moveTimelineClip(layout: Layout, index: number, lane: TimelineLane, track: number, desired: number, linked: boolean) {
  const current = layout.items[index];
  const active = laneSpan(current, lane);
  if (!active) return;
  const video = laneSpan(current, 'video');
  const audio = current.audioSpan;
  const paired = linked ? lane === 'video' ? audio : video : undefined;
  const delta = Math.max(-Math.min(active.offset, paired?.offset ?? active.offset), desired - active.offset);
  if (track === active.track && Math.abs(delta) < clipEpsilon) return;
  const movingVideo = video && (lane === 'video' || paired === video)
    ? { ...video, offset: video.offset + delta, track: lane === 'video' ? track : video.track } : undefined;
  const movingAudio = audio && (lane === 'audio' || paired === audio)
    ? { ...audio, offset: audio.offset + delta, track: (lane === 'audio' ? track : audio.track) as 1 | 2 } : undefined;
  const clips: TimelineClip[] = [];
  let selected = index;
  for (const [i, item] of layout.items.entries()) {
    if (i === index) {
      selected = clips.length;
      const positioned = positionedClip(item);
      clips.push({ ...positioned, at: movingVideo?.offset ?? item.offset,
        track: (movingVideo?.track ?? clipTrack(item)) as TimelineClip['track'],
        audio: asAudio(movingAudio ?? item.audioSpan) });
      continue;
    }
    clips.push(...assemble(positionedClip(item), keepOutside(laneSpan(item, 'video'), movingVideo),
      keepOutside(item.audioSpan, movingAudio)));
  }
  if (clips.length <= maxEditorClips) return { clips, index: selected };
}

export function splitPositionedClip(item: Item, position: number, lane: TimelineLane, linked: boolean) {
  function parts<T extends Span>(span: T | undefined, split: boolean): T[] {
    if (!span) return [];
    if (!split || position - span.offset < clipEpsilon || spanEnd(span) - position < clipEpsilon) return [span];
    const cut = span.start + (position - span.offset);
    return [{ ...span, end: cut }, { ...span, start: cut, offset: position }];
  }
  return assemble(positionedClip(item), parts(laneSpan(item, 'video'), lane === 'video' || linked),
    parts(item.audioSpan, lane === 'audio' || linked));
}

export function editorTimecode(value: number, rate: number) {
  const nominal = Math.max(1, Math.round(rate));
  const frame = Math.max(0, Math.floor(value * rate + .001));
  const whole = Math.floor(frame / nominal);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60, frame % nominal]
    .map(part => String(part).padStart(2, '0')).join(':');
}
