import { defaultTypography, layoutFontFamily, layoutTextLimit, type LayoutLayer } from '../../apps/desktop/layout-artwork.mjs';
import { limit } from './layout-model';

let measureContext: CanvasRenderingContext2D | null | undefined;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function wrapLine(paragraph: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const token of paragraph.match(/[^\s]+[^\S\r\n]*|[^\S\r\n]+/gu) ?? []) {
    if (measure((line + token).trimEnd()) <= width) {
      line += token;
      continue;
    }
    if (line) lines.push(line.trimEnd());
    line = '';
    if (measure(token.trimEnd()) <= width) {
      line = token;
      continue;
    }
    const word = token.trimEnd();
    for (const { segment } of graphemes.segment(word)) {
      if (line && measure(line + segment) > width) {
        lines.push(line.trimEnd());
        line = '';
      }
      line += segment;
    }
    line += token.slice(word.length);
  }
  return [...lines, line.trimEnd()];
}

export function measureLayoutText(layer: LayoutLayer): LayoutLayer {
  const typography = layer.typography ?? { ...defaultTypography };
  const fontSize = layer.fontSize ?? Math.min(1024, Math.max(12, layer.height * .18));
  const lineHeight = typography.lineHeight ?? fontSize * 1.2;
  const context = measureContext ??= document.createElement('canvas').getContext('2d');
  if (!context) return { ...layer, fontSize, typography };
  context.font = `${typography.italic ? 'italic' : 'normal'} ${typography.weight} ${fontSize}px ${layoutFontFamily(typography.family)}`;
  context.letterSpacing = `${typography.letterSpacing * fontSize / 100}px`;
  const measure = (text: string) => context.measureText(text).width;
  const paragraphs = String(layer.text).slice(0, layoutTextLimit).replaceAll('\t', '    ').split(/\r\n?|\n/);
  const lines = typography.sizing === 'auto-width' ? paragraphs : paragraphs.flatMap(line => wrapLine(line, layer.width, measure));
  const { fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText('Mg');
  const ascent = Number.isFinite(fontBoundingBoxAscent) ? fontBoundingBoxAscent : fontSize * .8;
  const descent = Number.isFinite(fontBoundingBoxDescent) ? fontBoundingBoxDescent : fontSize * .2;
  const baseline = (lineHeight + ascent - descent) / 2;
  const width = typography.sizing === 'auto-width' ? limit(Math.ceil(Math.max(...lines.map(measure))), 1, 8192) : layer.width;
  const height = typography.sizing !== 'fixed' ? limit(Math.ceil(lines.length * lineHeight), 1, 8192) : layer.height;
  return { ...layer, width, height, fontSize, typography, textLines: { lines, baseline, lineHeight } };
}
