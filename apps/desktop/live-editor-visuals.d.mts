import type { MediaAdjustments } from '../../ui/src/live-editor';
export const luma: readonly [number, number, number];
export const channelNames: readonly ['r', 'g', 'b'];
export function gaussianSigma(blur: number, width: number, height: number): number;
export function visualEffects(recipe: MediaAdjustments): {
  tone: boolean; balance: number[]; gain: number; mix: number[]; slope: number; bias: number; curve: number[];
  highlightsColor: number[]; shadowsColor: number[]; blur: number; sharp: number; lens: number[]; warp: boolean;
  darkness: number; coverage: number; noise: number; threshold: number; grainSize: number; grainColored: boolean;
  letter: number[]; pillar: number[]; letterColor: number[]; pillarColor: number[]; finish: boolean; active: boolean;
};

export function gradeRgb(rgb: number[], effects: ReturnType<typeof visualEffects>): number[];
