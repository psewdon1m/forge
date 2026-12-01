export const clipEpsilon = 1e-6;
export const clipTrack = clip => clip.track ?? 1;

export function timelineLayout(clips) {
  let cursor = 0;
  let duration = 0;
  const items = clips.map(clip => {
    const offset = clip.at ?? cursor;
    const end = offset + (clip.end - clip.start);
    if (!clip.videoHidden) {
      cursor = Math.max(cursor, end);
      duration = Math.max(duration, end);
    }
    const audioSpan = clip.audio === false ? undefined : {
      start: clip.audio?.start ?? clip.start,
      end: clip.audio?.end ?? clip.end,
      offset: clip.audio?.at ?? offset,
      track: clip.audio?.track ?? 1,
      muted: clip.audio?.muted ?? Boolean(clip.muted),
      volume: clip.audio?.volume ?? clip.adjustments?.volume ?? 1,
    };
    if (audioSpan) duration = Math.max(duration, audioSpan.offset + (audioSpan.end - audioSpan.start));
    return { ...clip, offset, audioSpan };
  });
  return { items, duration };
}

export function timelineSegments({ items, duration }, audioTrack) {
  const spans = items.map((clip, index) => {
    const span = audioTrack === undefined ? (clip.videoHidden ? undefined : clip)
      : clip.audioSpan?.track === audioTrack ? clip.audioSpan : undefined;
    return span && { index, offset: span.offset, end: span.offset + (span.end - span.start), track: clipTrack(span) };
  }).filter(Boolean);
  const boundaries = [...new Set([0, duration, ...spans.flatMap(span => [span.offset, span.end])])].sort((a, b) => a - b);
  const segments = [];
  for (let i = 1; i < boundaries.length; i++) {
    const offset = boundaries[i - 1];
    const end = boundaries[i];
    if (end - offset < clipEpsilon) continue;
    let selected;
    for (const span of spans) {
      if (span.offset > offset + clipEpsilon || span.end < end - clipEpsilon) continue;
      if (!selected || span.track >= selected.track) selected = span;
    }
    const index = selected?.index;
    const prior = segments.at(-1);
    if (prior && prior.index === index) prior.end = end;
    else segments.push({ offset, end, index });
  }
  return segments;
}
