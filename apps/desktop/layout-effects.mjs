import { blendModes, plusDarker } from './layout-blend.mjs';
import { isLayoutPaint, paintColor, paintImage, paintOpacity, withPaintOpacity } from './layout-paint.mjs';

export const effectNames = Object.freeze({
  'inner-shadow': 'Inner shadow',
  'drop-shadow': 'Drop shadow',
  'layer-blur': 'Layer blur',
  'background-blur': 'Background blur',
  noise: 'Noise',
  texture: 'Texture',
  glass: 'Glass',
});

export function newLayoutEffect(kind) {
  switch (kind) {
    case 'inner-shadow':
    case 'drop-shadow': return { kind, x: 0, y: 4, blur: 4, spread: 0, color: '#000000', opacity: 25, showBehind: false };
    case 'layer-blur':
    case 'background-blur': return { kind, mode: 'uniform', blur: 4, endBlur: 16, angle: 90 };
    case 'noise': return { kind, mode: 'duo', sizeX: .5, sizeY: .5, density: 100,
      first: { color: '#000000', opacity: 25 }, second: { color: '#ffffff', opacity: 25 } };
    case 'texture': return { kind, sizeX: 4, sizeY: 4, radius: 4, clip: false };
    case 'glass': return { kind, angle: -45, intensity: 80, refraction: 80, depth: 20, dispersion: 50, frost: 4, splay: 0 };
    default: throw new Error('Unknown Framework effect.');
  }
}

export function layoutEffects(layer) {
  if (layer.effects) return layer.effects;
  if (!layer.shadow) return [];
  const { x, y, blur, color, opacity } = layer.shadow;
  return [{ kind: 'drop-shadow', x, y, blur, color, opacity, spread: 0, showBehind: true }];
}

export function validateLayoutEffects(effects) {
  if (!Array.isArray(effects) || effects.length > 7) throw new Error('A Framework layer can hold up to seven effects.');
  const seen = new Set();
  function numeric(effect, keys, min, max) {
    for (const key of keys) {
      if (!Number.isFinite(effect?.[key]) || effect[key] < min || effect[key] > max) throw new Error('Invalid Framework effect ' + key + '.');
    }
  }
  function tint(value) {
    if (!isLayoutPaint(value?.color)) throw new Error('Invalid Framework effect paint.');
    numeric(value, ['opacity'], 0, 100);
  }
  for (const effect of effects) {
    if (!effect || !Object.hasOwn(effectNames, effect.kind) || seen.has(effect.kind) ||
      effect.enabled !== undefined && typeof effect.enabled !== 'boolean') throw new Error('Invalid or duplicated Framework effect.');
    seen.add(effect.kind);
    switch (effect.kind) {
      case 'inner-shadow':
      case 'drop-shadow':
        tint(effect);
        numeric(effect, ['x', 'y', 'spread'], -256, 256);
        numeric(effect, ['blur'], 0, 128);
        if (typeof effect.showBehind !== 'boolean') throw new Error('Invalid Framework shadow setting.');
        break;
      case 'layer-blur':
      case 'background-blur':
        if (!['uniform', 'progressive'].includes(effect.mode)) throw new Error('Invalid Framework blur mode.');
        numeric(effect, ['blur', 'endBlur'], 0, 128);
        numeric(effect, ['angle'], -360, 360);
        break;
      case 'noise':
        if (!['mono', 'duo', 'multi'].includes(effect.mode)) throw new Error('Invalid Framework noise mode.');
        tint(effect.first);
        tint(effect.second);
        numeric(effect, ['sizeX', 'sizeY'], .25, 128);
        numeric(effect, ['density'], 0, 100);
        break;
      case 'texture':
        numeric(effect, ['sizeX', 'sizeY'], .25, 128);
        numeric(effect, ['radius'], 0, 128);
        if (typeof effect.clip !== 'boolean') throw new Error('Invalid Framework texture setting.');
        break;
      case 'glass':
        numeric(effect, ['angle'], -360, 360);
        numeric(effect, ['intensity', 'refraction', 'depth', 'dispersion', 'splay'], 0, 100);
        numeric(effect, ['frost'], 0, 128);
        break;
    }
  }
}

export function foregroundEffect(effect) { return !['background-blur', 'glass'].includes(effect.kind); }

const channels = ['R', 'G', 'B'];
const xmlImage = markup => 'data:image/svg+xml,' + encodeURIComponent(markup);
const box = ({ x, y, width, height }) => ({ x, y, width, height });

function gradientImage(stops, angle, bounds, region) {
  const radians = angle * Math.PI / 180;
  const xDirection = Math.cos(radians);
  const yDirection = Math.sin(radians);
  const xComponent = xDirection * region.width;
  const yComponent = yDirection * region.height;
  const length = Math.abs(xDirection) * bounds.width + Math.abs(yDirection) * bounds.height;
  const scale = 50 * length / (xComponent ** 2 + yComponent ** 2);
  const x = xComponent * scale;
  const y = yComponent * scale;
  return xmlImage(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><linearGradient id="g" x1="${50 - x}%" y1="${50 - y}%" x2="${50 + x}%" y2="${50 + y}%">${stops}</linearGradient><rect width="128" height="128" fill="url(#g)"/></svg>`);
}

export function effectFilter(id, bounds, effects, strength = 100, blend = 'normal') {
  const primitives = [];
  let next = 0;
  const add = (tag, attrs, children = '') => {
    const result = 'fx' + ++next;
    const attributes = Object.entries({ ...attrs, result }).map(([key, value]) => ` ${key}="${value}"`).join('');
    primitives.push(children ? `<${tag}${attributes}>${children}</${tag}>` : `<${tag}${attributes}/>`);
    return result;
  };
  const blur = (input, amount, edgeMode = 'none') => add('feGaussianBlur', { in: input, stdDeviation: amount / 2, edgeMode });
  const composite = (input, second, operator, extra = {}) => add('feComposite', { in: input, in2: second, operator, ...extra });
  const turbulence = (x, y) => add('feTurbulence', { type: 'fractalNoise', baseFrequency: `${.5 / x} ${.5 / y}`, numOctaves: 2, seed: 17 });
  const displace = (input, map, scale) => add('feDisplacementMap', { in: input, in2: map, scale, xChannelSelector: 'R', yChannelSelector: 'G' });
  const pad = Math.min(4096, effects.reduce((extent, effect) => {
    if (effect.kind.endsWith('shadow')) return extent + Math.max(Math.abs(effect.x), Math.abs(effect.y)) + Math.abs(effect.spread) + effect.blur * 2;
    if (effect.kind === 'texture') return extent + effect.radius;
    if (effect.kind === 'glass') return extent + effect.frost * 2 + effect.refraction + effect.dispersion / 4;
    if (effect.kind.endsWith('blur')) return extent + 2 * (effect.mode === 'uniform' ? effect.blur : Math.max(effect.blur, effect.endBlur));
    return extent;
  }, 4));
  const region = { x: bounds.x - pad, y: bounds.y - pad, width: bounds.width + 2 * pad, height: bounds.height + 2 * pad };
  const image = href => add('feImage', { ...box(region), href, preserveAspectRatio: 'none' });
  const tint = (mask, paint, opacity) => {
    const alpha = paintOpacity(paint) * opacity / 100;
    const source = typeof paint === 'string' || paint.kind === 'solid'
      ? add('feFlood', { 'flood-color': paintColor(paint), 'flood-opacity': alpha / 100 })
      : image(paintImage(withPaintOpacity(paint, alpha), region.width, region.height));
    return composite(source, mask, 'in');
  };
  let input = 'SourceGraphic';

  for (const effect of effects) {
    switch (effect.kind) {
      case 'drop-shadow':
      case 'inner-shadow': {
        const { x, y, spread, color, opacity, showBehind } = effect;
        const inner = effect.kind === 'inner-shadow';
        if (!inner && showBehind && !spread && (typeof color === 'string' || color.kind === 'solid')) {
          input = add('feDropShadow', { in: input, dx: x, dy: y, stdDeviation: effect.blur / 2,
            'flood-color': paintColor(color), 'flood-opacity': opacity * paintOpacity(color) / 10000 });
          break;
        }
        const mask = spread ? add('feMorphology', { in: input, operator: (spread > 0) !== inner ? 'dilate' : 'erode', radius: Math.abs(spread) }) : input;
        const shifted = add('feOffset', { in: blur(mask, effect.blur), dx: x, dy: y });
        if (inner) {
          input = composite(tint(composite(input, shifted, 'out'), color, opacity), input, 'atop');
        } else {
          const silhouette = add('feComponentTransfer', { in: input }, '<feFuncA type="linear" slope="255"/>');
          const shadow = tint(showBehind ? shifted : composite(shifted, silhouette, 'out'), color, opacity);
          input = composite(input, shadow, 'over');
        }
        break;
      }
      case 'layer-blur':
      case 'background-blur': {
        if (effect.mode === 'uniform' || effect.blur === effect.endBlur) {
          input = blur(input, effect.blur);
          break;
        }
        const passes = [];
        for (let sample = 0; sample <= 4; sample++) {
          const stops = Array.from({ length: 5 }, (_, point) =>
            `<stop offset="${point / 4}" stop-color="white" stop-opacity="${point === sample ? 1 : 0}"/>`).join('');
          const radius = effect.blur + (effect.endBlur - effect.blur) * sample / 4;
          passes.push(composite(blur(input, radius), image(gradientImage(stops, effect.angle, bounds, region)), 'in'));
        }
        input = passes.reduce((sum, pass) => composite(sum, pass, 'arithmetic', { k2: 1, k3: 1 }));
        break;
      }
      case 'noise': {
        if (!effect.density) break;
        const random = turbulence(effect.sizeX, effect.sizeY);
        const opacityMap = add('feColorMatrix', { in: random, values: '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 1 0 0 0 0' });
        const gate = values => add('feComponentTransfer', { in: opacityMap }, `<feFuncA type="discrete" tableValues="${values.join(' ')}"/>`);
        const density = effect.density / 100;
        const values = Array.from({ length: 64 }, (_, index) => (index + .5) / 64);
        if (effect.mode === 'multi') {
          const mask = gate(values.map(value => Math.abs(value - .5) <= density / 2 ?
            effect.first.opacity * paintOpacity(effect.first.color) / 10000 : 0));
          input = composite(composite(random, mask, 'in'), input, 'atop');
        } else {
          const first = gate(values.map(value => value >= .5 - (effect.mode === 'duo' ? 0 : density / 2) && value < .5 + density / 2 ? 1 : 0));
          let noise = tint(first, effect.first.color, effect.first.opacity);
          if (effect.mode === 'duo') {
            const second = gate(values.map(value => value >= .5 - density / 2 && value < .5 ? 1 : 0));
            noise = composite(noise, tint(second, effect.second.color, effect.second.opacity), 'over');
          }
          input = composite(noise, input, 'atop');
        }
        break;
      }
      case 'texture': {
        const textured = displace(input, turbulence(effect.sizeX, effect.sizeY), effect.radius * 2);
        input = effect.clip ? composite(textured, input, 'in') : textured;
        break;
      }
      case 'glass': {
        const frosted = blur(input, effect.frost, 'duplicate');
        const map = turbulence(Math.max(12, bounds.width / (4 + effect.splay / 8)), Math.max(12, bounds.height / (4 + effect.splay / 8)));
        const scale = effect.refraction * (.15 + effect.depth / 100);
        const refracted = displace(frosted, map, scale);
        const dispersion = effect.dispersion / 8;
        let glass = refracted;
        if (dispersion && scale) {
          const split = channels.map((_, channel) => {
            const shifted = displace(frosted, map, scale + (channel - 1) * dispersion);
            const matrix = [0, 1, 2].map(index => Array.from({ length: 5 }, (_, column) => Number(index === channel && column === channel)).join(' '));
            return add('feColorMatrix', { in: shifted, values: [...matrix, '0 0 0 1 0'].join(' ') });
          });
          glass = split.reduce((sum, band) => composite(sum, band, 'arithmetic', { k2: 1, k3: 1 }));
          glass = composite(glass, refracted, 'in');
        }
        const light = image(gradientImage(`<stop stop-color="white" stop-opacity="${effect.intensity / 100 * (.15 + effect.depth / 200)}"/><stop offset=".65" stop-color="white" stop-opacity="0"/><stop offset="1" stop-color="black" stop-opacity="${effect.intensity / 500}"/>`, effect.angle, bounds, region));
        input = composite(light, glass, 'atop');
        break;
      }
    }
  }
  if (!primitives.length) return '';
  if (blend === 'plus-darker') {
    const result = 'fx' + ++next;
    primitives.push(plusDarker(input, 'SourceGraphic', result));
    input = result;
  } else if (blend === 'plus-lighter') {
    input = composite(input, 'SourceGraphic', 'arithmetic', { k2: 1, k3: 1 });
  } else if (blend !== 'normal' && blend !== 'pass-through' && blendModes.includes(blend)) {
    input = add('feBlend', { in: input, in2: 'SourceGraphic', mode: blend });
  }
  if (strength < 100) composite(input, 'SourceGraphic', 'arithmetic', { k2: strength / 100, k3: 1 - strength / 100 });
  return `<filter id="${id}" filterUnits="userSpaceOnUse" x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" color-interpolation-filters="sRGB">${primitives.join('')}</filter>`;
}
