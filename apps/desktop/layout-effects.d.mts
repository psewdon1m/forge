import type { LayoutPaint } from './layout-paint.mjs';

export type EffectColor = { color: LayoutPaint; opacity: number };
type EffectState = { enabled?: boolean };
export type ShadowEffect = EffectState & EffectColor & {
  kind: 'inner-shadow' | 'drop-shadow'; x: number; y: number; blur: number; spread: number; showBehind: boolean;
};
export type BlurEffect = EffectState & {
  kind: 'layer-blur' | 'background-blur'; mode: 'uniform' | 'progressive'; blur: number; endBlur: number; angle: number;
};
export type NoiseEffect = EffectState & {
  kind: 'noise'; mode: 'mono' | 'duo' | 'multi'; sizeX: number; sizeY: number; density: number;
  first: EffectColor; second: EffectColor;
};
export type TextureEffect = EffectState & {
  kind: 'texture'; sizeX: number; sizeY: number; radius: number; clip: boolean;
};
export type GlassEffect = EffectState & {
  kind: 'glass'; angle: number; intensity: number; refraction: number; depth: number; dispersion: number; frost: number; splay: number;
};
export type LayoutEffect = ShadowEffect | BlurEffect | NoiseEffect | TextureEffect | GlassEffect;
export type EffectKind = LayoutEffect['kind'];
export const effectNames: Readonly<Record<EffectKind, string>>;
export function newLayoutEffect(kind: EffectKind): LayoutEffect;
export function layoutEffects(layer: { effects?: LayoutEffect[]; shadow?: Omit<ShadowEffect, 'kind' | 'spread' | 'showBehind'> }): LayoutEffect[];
export function validateLayoutEffects(effects: unknown): void;
export function foregroundEffect(effect: LayoutEffect): boolean;
export function effectFilter(id: string, bounds: { x: number; y: number; width: number; height: number }, effects: LayoutEffect[], strength?: number, blend?: string): string;
