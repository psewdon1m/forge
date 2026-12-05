import { whiteBalanceCoefficients } from './live-editor-white-balance.mjs';

export const luma = [.299, .587, .114];
export const channelNames = ['r', 'g', 'b'];
const neutral = '#808080';

function amount(recipe, key, min, max, initial = 0) {
  const value = recipe[key] ?? initial;
  if (!Number.isFinite(value) || value < min || value > max) throw new Error('Invalid ' + key + ' adjustment.');
  return value;
}

function color(recipe, key, fallback) {
  const value = recipe[key] ?? fallback;
  if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) throw new Error('Choose an RGB color.');
  return [1, 3, 5].map(offset => parseInt(value.slice(offset, offset + 2), 16));
}

export function visualEffects(recipe) {
  const { grainColored = false } = recipe;
  if (typeof grainColored !== 'boolean') throw new Error('Choose monochrome or colored grain.');
  const grainSize = amount(recipe, 'grainSize', 1, 12, 1);
  if (!Number.isInteger(grainSize)) throw new Error('Invalid grain size adjustment.');
  const sides = (size, first, last) => {
    if ([first, last].some(side => side !== undefined && typeof side !== 'boolean')) throw new Error('Choose valid matte sides.');
    return [first === false ? 0 : size, last === false ? 0 : size];
  };
  const exposure = amount(recipe, 'exposure', -2, 2);
  const contrast = amount(recipe, 'contrast', -.8, 1);
  const saturation = amount(recipe, 'saturation', -1, 2);
  const temperature = amount(recipe, 'temperature', -1, 1);
  const tint = amount(recipe, 'tint', -1, 1);
  const highlights = amount(recipe, 'highlights', -1, 1);
  const shadows = amount(recipe, 'shadows', -1, 1);
  const decay = amount(recipe, 'decay', 0, 1);
  const highlightsColor = color(recipe, 'highlightColor', neutral).map(channel => (channel - 128) / 512);
  const shadowsColor = color(recipe, 'shadowColor', neutral).map(channel => (channel - 128) / 512);
  const gain = 2 ** exposure;
  const balance = whiteBalanceCoefficients(temperature, tint);
  const mix = luma.map(weight => weight * (contrast - saturation));
  const slope = 1 + saturation;
  const bias = -.5 * contrast;
  const curve = [.14 * decay, .10 * shadows + .06 * decay, .16 * highlights];
  const tone = [exposure, contrast, saturation, temperature, tint, highlights, shadows, decay,
    ...highlightsColor, ...shadowsColor].some(Boolean);
  const blur = amount(recipe, 'blur', 0, .05);
  const sharp = .45 * amount(recipe, 'sharpen', 0, 1.5);
  const lens = [amount(recipe, 'distortion', -1, 1), amount(recipe, 'squeeze', .5, 2, 1),
    amount(recipe, 'curvatureX', -1, 1), amount(recipe, 'curvatureY', -1, 1)];
  const warp = lens.some((value, index) => value !== (index === 1 ? 1 : 0));
  const darkness = amount(recipe, 'vignetteDarkness', 0, 1, amount(recipe, 'vignette', 0, 1));
  const coverage = amount(recipe, 'vignetteCoverage', 0, 1, .65);
  const grain = amount(recipe, 'grain', 0, 1);
  const threshold = amount(recipe, 'grainThreshold', 0, 1);
  const noise = threshold < 1 ? grain : 0;
  const letter = sides(amount(recipe, 'letterbox', 0, .5), recipe.letterboxTop, recipe.letterboxBottom);
  const pillar = sides(amount(recipe, 'pillarbox', 0, .5), recipe.pillarboxLeft, recipe.pillarboxRight);
  const letterColor = color(recipe, 'letterboxColor', '#000000');
  const pillarColor = color(recipe, 'pillarboxColor', '#000000');
  const finish = Boolean(darkness || noise || letter.some(Boolean) || pillar.some(Boolean));
  return { tone, balance, gain, mix, slope, bias, curve, highlightsColor, shadowsColor,
    blur, sharp, lens, warp, darkness, coverage, noise, threshold, grainSize, grainColored,
    letter, pillar, letterColor, pillarColor, finish, active: Boolean(tone || blur || sharp || warp || finish) };
}

// Keep the preview's Gaussian radius and the export sigma relative to the same frame edge.
export const gaussianSigma = (blur, width, height) => blur * Math.min(width, height);

const unit = value => Math.max(0, Math.min(1, value));

export function gradeRgb(rgb, effects) {
  const { balance, gain, mix, slope, bias, curve, shadowsColor, highlightsColor } = effects;
  const wb = rgb.map((value, i) => unit(gain * (value + balance[i] * value * (1 - value))));
  const offset = wb[0] * mix[0] + wb[1] * mix[1] + wb[2] * mix[2] + bias;
  return wb.map((value, i) => {
    const x = unit(slope * value + offset);
    const correction = x < .25 ? curve[0] * (1 - x * 4) + curve[1] * x * 4
      : x > .75 ? curve[2] * (4 - 4 * x)
        : curve[1] + (curve[2] - curve[1]) * (x - .25) * 2;
    return unit(x + correction + shadowsColor[i] * (1 - x) ** 2 + highlightsColor[i] * x ** 2);
  });
}
