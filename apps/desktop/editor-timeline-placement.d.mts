type Clip = { start: number; end: number; at?: number; track?: 1 | 2 | 3; muted?: boolean; videoHidden?: boolean;
  adjustments?: { volume?: number }; audio?: false | { start: number; end: number; at: number; track?: 1 | 2; muted?: boolean; volume?: number } };
export type TimelineAudioSpan = { start: number; end: number; offset: number; track: 1 | 2; muted: boolean; volume: number };
export type TimelineSegment = { offset: number; end: number; index?: number };

export const clipEpsilon: number;
export function clipTrack(clip: Clip): 1 | 2 | 3;
export function timelineLayout<T extends Clip>(clips: T[]): { items: (T & { offset: number; audioSpan?: TimelineAudioSpan })[]; duration: number };
export function timelineSegments(layout: ReturnType<typeof timelineLayout>, audioTrack?: 1 | 2): TimelineSegment[];
