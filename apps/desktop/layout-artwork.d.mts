import type { LayoutEffect } from './layout-effects.mjs';
import type { LayoutPaint } from './layout-paint.mjs';

export type LayoutBoolean = 'union' | 'subtract' | 'intersect' | 'exclude';
export type LayoutKind = 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'polygon' | 'star' | 'path' | 'text' | 'image' | 'video' | 'group' | 'adjustment' | 'boolean';
export type LayoutPoint = { x: number; y: number };
export type LayoutCrop = { left: number; top: number; right: number; bottom: number };
export type LayoutStroke = { color: LayoutPaint; width: number };
export type LayoutShadow = { color: LayoutPaint; x: number; y: number; blur: number; opacity: number };
export type LayoutAsset = { src: string; width: number; height: number };
export type LayoutBounds = { x: number; y: number; width: number; height: number };
export type LayoutTypography = {
  family: string; weight: number; italic: boolean; lineHeight: number | null; letterSpacing: number;
  sizing: 'auto-width' | 'auto-height' | 'fixed'; horizontal: 'left' | 'center' | 'right'; vertical: 'top' | 'middle' | 'bottom';
};
export type LayoutTextLines = { lines: string[]; baseline: number; lineHeight: number };
export type LayoutLayer = LayoutBounds & {
  id: string; kind: LayoutKind; fill: LayoutPaint; text: string; name?: string; source?: string; children?: LayoutLayer[];
  rotation?: number; flipX?: boolean; flipY?: boolean; aspectLocked?: boolean; hidden?: boolean; locked?: boolean;
  mask?: boolean; lineUp?: boolean; reverse?: boolean; vertices?: number; innerRadius?: number;
  radius?: number; opacity?: number; blend?: string; fillEnabled?: boolean; operation?: LayoutBoolean;
  points?: LayoutPoint[]; closed?: boolean;
  stroke?: LayoutStroke; shadow?: LayoutShadow; effects?: LayoutEffect[]; fontSize?: number; fit?: 'contain' | 'cover' | 'stretch'; crop?: LayoutCrop;
  typography?: LayoutTypography; textLines?: LayoutTextLines;
};
export type LayoutFrame = LayoutBounds & {
  id: string; name: string; fill: LayoutPaint; transparent?: boolean; exportEnabled?: boolean; items: LayoutLayer[];
};
export const blendModes: readonly string[];
export const booleanOperations: Readonly<Record<LayoutBoolean, string>>;
export const layoutMaskKinds: readonly LayoutKind[];
export const defaultTypography: Readonly<LayoutTypography>;
export const layoutTextLimit: number;
export function validFontFamily(value: unknown): value is string;
export function layoutFontFamily(family: string): string;
export function layerTransform(layer: LayoutLayer): string;
export function layoutLinePoints(layer: LayoutLayer): [{ x: number; y: number }, { x: number; y: number }];
export function layoutLinePath(layer: LayoutLayer): string;
export function validateLayoutFrame(frame: LayoutFrame): void;
export const layoutCanvasId: string;
export function layoutCanvas(items?: LayoutLayer[]): LayoutFrame;
export function artworkBounds(layer: LayoutLayer): LayoutBounds;
export function paintLayoutFrame(frame: LayoutFrame, images: ReadonlyMap<string, LayoutAsset>, prefix: string, preview?: boolean, viewport?: LayoutBounds): string;
