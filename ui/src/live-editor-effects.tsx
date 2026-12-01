import { memo, useId } from 'react';
import type { MediaAdjustments } from './live-editor';

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const rgb = (color = '#808080') => [1, 3, 5].map(offset => (parseInt(color.slice(offset, offset + 2), 16) - 128) / 512);

function curve(shadows: number, highlights: number, decay: number) {
  const low = .10 * shadows + .06 * decay;
  const high = .16 * highlights;
  return Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    if (x < .25) return x + .14 * decay * (1 - x * 4) + low * x * 4;
    if (x > .75) return x + high * (1 - (x - .75) * 4);
    return x + low + (high - low) * (x - .25) * 2;
  });
}

const EditorEffects = memo(function EditorEffects({ id, recipe }: { id: string; recipe: MediaAdjustments }) {
  const { exposure = 0, contrast = 0, saturation = 0, shadows = 0, highlights = 0, decay = 0,
    temperature = 0, tint = 0, grain = 0, vignette = 0, sharpen = 0 } = recipe;
  const mids = [.20 * temperature + .10 * tint, -.18 * tint, -.20 * temperature + .10 * tint];
  const lows = rgb(recipe.shadowColor);
  const highs = rgb(recipe.highlightColor);
  const corrections = curve(shadows, highlights, decay);
  const channel = (i: number) => corrections.map((value, index) => {
    const x = index / 64;
    return clamp(value + lows[i] * (1 - x) ** 2 + mids[i] * 4 * x * (1 - x) + highs[i] * x ** 2).toFixed(5);
  }).join(' ');
  const weights = [.299, .587, .114].map(luma => luma * (contrast - saturation));
  const matrix = weights.flatMap((_, row) => [...weights.map((weight, column) =>
    weight + (row === column ? 1 + saturation : 0)), 0, -.5 * contrast]).concat([0, 0, 0, 1, 0]).join(' ');
  const gain = 2 ** exposure;
  const sharp = sharpen * .45;
  const noise = grain > 0;
  const shade = vignette > 0;
  const gradient = shade ? 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">' +
    '<defs><radialGradient id="v" r="70%"><stop stop-color="white"/><stop offset="35%" stop-color="white"/>' +
    '<stop offset="100%" stop-color="rgb(' + Array(3).fill(Math.round(255 * (1 - vignette * .72))).join(',') +
    ')"/></radialGradient></defs><rect width="100" height="100" fill="url(#v)"/></svg>') : undefined;
  return <svg className="live-media-effects" aria-hidden="true" width="0" height="0">
    <defs><filter id={id} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
      {exposure !== 0 && <feComponentTransfer>
        <feFuncR type="linear" slope={gain} /><feFuncG type="linear" slope={gain} /><feFuncB type="linear" slope={gain} />
      </feComponentTransfer>}
      {(contrast !== 0 || saturation !== 0) && <feColorMatrix type="matrix" values={matrix} />}
      {(shadows !== 0 || highlights !== 0 || temperature !== 0 || tint !== 0 || decay !== 0 || lows.some(Boolean) || highs.some(Boolean)) &&
        <feComponentTransfer>
          <feFuncR type="table" tableValues={channel(0)} /><feFuncG type="table" tableValues={channel(1)} />
          <feFuncB type="table" tableValues={channel(2)} />
        </feComponentTransfer>}
      {shade && <feComponentTransfer result="lit" />}
      {shade && <feImage href={gradient} preserveAspectRatio="none" result="vignette" />}
      {shade && <feBlend in="lit" in2="vignette" mode="multiply" />}
      {shade && <feComposite in2="SourceAlpha" operator="in" />}
      {sharp > 0 && <feConvolveMatrix order={3} edgeMode="duplicate" preserveAlpha
        kernelMatrix={[0, -sharp, 0, -sharp, 1 + 4 * sharp, -sharp, 0, -sharp, 0].join(' ')} />}
      {noise && <feComponentTransfer result="detailed" />}
      {noise && <feTurbulence type="fractalNoise" baseFrequency=".82" numOctaves={1} seed={17} />}
      {noise && <feColorMatrix type="saturate" values="0" />}
      {noise && <feComponentTransfer result="grain"><feFuncA type="linear" slope={grain * .33} /></feComponentTransfer>}
      {noise && <feBlend in="detailed" in2="grain" mode="soft-light" />}
      {noise && <feComposite in2="SourceAlpha" operator="in" />}
    </filter></defs>
  </svg>;
});

export function useEditorEffects(recipe: MediaAdjustments) {
  const id = useId();
  const active = [recipe.exposure, recipe.contrast, recipe.saturation, recipe.decay, recipe.temperature, recipe.tint,
    recipe.highlights, recipe.shadows, recipe.vignette, recipe.sharpen, recipe.grain].some(Boolean) ||
    [recipe.highlightColor, recipe.shadowColor].some(color => color && color !== '#808080');
  return active ? { filter: 'url("#' + id + '")', definition: <EditorEffects id={id} recipe={recipe} /> } : {};
}
