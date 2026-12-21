import { effectFilter, foregroundEffect, layoutEffects, validateLayoutEffects } from './layout-effects.mjs';
import { blendModes, plusDarker } from './layout-blend.mjs';
import { isLayoutPaint, paintColor, paintDefinition, paintOpacity } from './layout-paint.mjs';
export { blendModes } from './layout-blend.mjs';

const escaped = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]);

export const layoutMaskKinds = Object.freeze(['rectangle', 'ellipse', 'polygon', 'star']);
const styles = [...layoutMaskKinds, 'line', 'arrow', 'path', 'text', 'image', 'video', 'group', 'adjustment', 'boolean'];
const imageFits = { contain: 'xMidYMid meet', cover: 'xMidYMid slice', stretch: 'none' };
export const booleanOperations = Object.freeze({ union: 'Union', subtract: 'Subtract', intersect: 'Intersect', exclude: 'Exclude' });
const booleanComposites = { union: 'over', subtract: 'out', intersect: 'in', exclude: 'xor' };
export const layoutTextLimit = 4000;
export const defaultTypography = Object.freeze({
  family: 'Arial', weight: 400, italic: false, lineHeight: null, letterSpacing: 0,
  sizing: 'fixed', horizontal: 'left', vertical: 'top',
});

export function validFontFamily(value) {
  return typeof value === 'string' && /^[\p{L}\p{M}\p{N} ._()'&+-]{1,80}$/u.test(value) && !!value.trim();
}

export function layoutFontFamily(family) {
  return validFontFamily(family) ? `"${family.trim()}",Arial,sans-serif` : 'Arial,sans-serif';
}

export function layerTransform(layer) {
  if (layer.kind === 'group' || layer.kind === 'boolean') return `translate(${layer.x} ${layer.y})`;
  const rotation = layer.rotation ?? 0;
  if (!rotation && !layer.flipX && !layer.flipY) return '';
  const x = layer.x + layer.width / 2;
  const y = layer.y + layer.height / 2;
  return `translate(${x} ${y}) rotate(${rotation}) scale(${layer.flipX ? -1 : 1} ${layer.flipY ? -1 : 1}) translate(${-x} ${-y})`;
}

function number(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid Framework ${label}.`);
  return value;
}

function color(value) {
  if (!isLayoutPaint(value)) throw new Error('Choose a valid Framework paint.');
  return value;
}

function validateTypography({ typography, textLines }) {
  if (typography !== undefined) {
    if (!typography || !validFontFamily(typography.family) || typeof typography.italic !== 'boolean' ||
      !['auto-width', 'auto-height', 'fixed'].includes(typography.sizing) ||
      !['left', 'center', 'right'].includes(typography.horizontal) ||
      !['top', 'middle', 'bottom'].includes(typography.vertical)) throw new Error('Invalid Framework typography.');
    number(typography.weight, 100, 900, 'font weight');
    number(typography.letterSpacing, -50, 200, 'letter spacing');
    if (typography.lineHeight !== null) number(typography.lineHeight, 1, 4096, 'line height');
  }
  if (textLines !== undefined) {
    if (!textLines || !Array.isArray(textLines.lines) || !textLines.lines.length || textLines.lines.length > layoutTextLimit + 1 ||
      textLines.lines.some(line => typeof line !== 'string') ||
      textLines.lines.reduce((length, line) => length + line.length, 0) > 4 * layoutTextLimit) throw new Error('Invalid Framework text lines.');
    number(textLines.baseline, -2048, 8192, 'text baseline');
    number(textLines.lineHeight, 1, 4096, 'measured line height');
  }
}

export function validateLayoutFrame(frame) {
  number(frame.width, 1, 8192, 'width');
  number(frame.height, 1, 8192, 'height');
  color(frame.fill);
  if (typeof frame.name !== 'string' || !frame.name.trim() || frame.name.length > 100) throw new Error('Name every Framework frame.');
  let count = 0;
  function validate(items, depth) {
    if (!Array.isArray(items) || depth > 10) throw new Error('Invalid Framework layer hierarchy.');
    for (const item of items) {
      if (++count > 100 || !styles.includes(item.kind)) throw new Error('A Framework frame can hold up to 100 layers.');
      number(item.x, -100000, 100000, 'X position');
      number(item.y, -100000, 100000, 'Y position');
      number(item.width, 1, 8192, 'layer width');
      number(item.height, 1, 8192, 'layer height');
      number(item.opacity ?? 100, 0, 100, 'opacity');
      if (item.blend && !blendModes.includes(item.blend)) throw new Error('Invalid Framework blend mode.');
      if (item.effects !== undefined) validateLayoutEffects(item.effects);
      else if (item.shadow) validateLayoutEffects(layoutEffects(item));
      if (item.kind === 'adjustment') continue;
      if (item.kind === 'boolean') {
        if (!Object.hasOwn(booleanOperations, item.operation) || !Array.isArray(item.children) || item.children.length !== 2 ||
          item.children.some(child => !child || child.mask || child.kind === 'adjustment')) throw new Error('Invalid Framework Boolean operands.');
        validate(item.children, depth + 1);
        continue;
      }
      if (item.kind === 'group') { validate(item.children, depth + 1); continue; }
      number(item.rotation ?? 0, -360, 360, 'rotation');
      number(item.radius ?? 0, 0, 8192, 'corner radius');
      color(item.fill);
      if (item.stroke) {
        color(item.stroke.color);
        number(item.stroke.width, 0, 256, 'stroke width');
      }
      if (item.fontSize !== undefined) number(item.fontSize, 1, 1024, 'font size');
      if (item.kind === 'text') validateTypography(item);
      if (item.kind === 'polygon' || item.kind === 'star') {
        const vertices = item.vertices ?? (item.kind === 'polygon' ? 3 : 5);
        if (!Number.isInteger(vertices)) throw new Error('Invalid Framework vertex count.');
        number(vertices, 3, 32, 'vertex count');
        if (item.kind === 'star') number(item.innerRadius ?? 50, 5, 95, 'star radius');
      }
      if (item.kind === 'path') {
        if (!Array.isArray(item.points) || item.points.length < 2 || item.points.length > 128) throw new Error('A Framework path needs 2 to 128 points.');
        for (const point of item.points) {
          number(point.x, 0, 1, 'path X');
          number(point.y, 0, 1, 'path Y');
        }
      }
      if (item.fit && !Object.hasOwn(imageFits, item.fit)) throw new Error('Invalid Framework image fit.');
      if (item.crop) {
        for (const edge of ['left', 'top', 'right', 'bottom']) number(item.crop[edge], 0, 99, 'crop');
        if (item.crop.left + item.crop.right >= 100 || item.crop.top + item.crop.bottom >= 100) throw new Error('Leave a visible area in each image crop.');
      }
    }
  }
  validate(frame.items, 0);
}

function box({ x, y, width, height }) {
  return `x="${x}" y="${y}" width="${width}" height="${height}"`;
}

function shape(layer, attributes = '') {
  const { x, y, width, height } = layer;
  if (layer.kind === 'ellipse') return `<ellipse cx="${x + width / 2}" cy="${y + height / 2}" rx="${width / 2}" ry="${height / 2}" ${attributes}/>`;
  if (layer.kind === 'polygon' || layer.kind === 'star') {
    const star = layer.kind === 'star';
    const count = (layer.vertices ?? (star ? 5 : 3)) * (star ? 2 : 1);
    const points = Array.from({ length: count }, (_, index) => {
      const angle = index * 2 * Math.PI / count;
      const radius = star && index % 2 ? (layer.innerRadius ?? 50) / 100 : 1;
      return { x: Math.sin(angle) * radius, y: -Math.cos(angle) * radius };
    });
    const left = Math.min(...points.map(point => point.x));
    const top = Math.min(...points.map(point => point.y));
    const scaleX = width / (Math.max(...points.map(point => point.x)) - left);
    const scaleY = height / (Math.max(...points.map(point => point.y)) - top);
    const coordinates = points.map(point => `${x + (point.x - left) * scaleX},${y + (point.y - top) * scaleY}`).join(' ');
    return `<polygon points="${coordinates}" ${attributes}/>`;
  }
  return `<rect ${box(layer)} rx="${Math.min(layer.radius ?? 0, width / 2, height / 2)}" ${attributes}/>`;
}

function lineMarkup(layer, attributes) {
  if (layer.kind === 'line') {
    const { x, y, width, height } = layer;
    return `<line x1="${x}" y1="${layer.lineUp ? y + height : y}" x2="${x + width}" y2="${layer.lineUp ? y : y + height}"${attributes}/>`;
  }
  return `<path d="${layoutLinePath(layer)}" fill="none" stroke-linecap="round" stroke-linejoin="round"${attributes}/>`;
}

export function layoutLinePoints(layer) {
  const { x, y, width, height } = layer;
  const a = { x, y: layer.lineUp ? y + height : y };
  const b = { x: x + width, y: layer.lineUp ? y : y + height };
  return layer.kind === 'arrow' && layer.reverse ? [b, a] : [a, b];
}

export function layoutLinePath(layer) {
  const [start, tip] = layoutLinePoints(layer);
  if (layer.kind === 'line') return `M${start.x} ${start.y} L${tip.x} ${tip.y}`;
  const length = Math.hypot(tip.x - start.x, tip.y - start.y);
  const ux = (tip.x - start.x) / length;
  const uy = (tip.y - start.y) / length;
  const head = Math.min(length * .35, Math.max(10, (layer.stroke?.width || 2) * 4));
  const backX = tip.x - ux * head;
  const backY = tip.y - uy * head;
  const half = head * .54;
  return `M${start.x} ${start.y} L${tip.x} ${tip.y} M${backX - uy * half} ${backY + ux * half} L${tip.x} ${tip.y} L${backX + uy * half} ${backY - ux * half}`;
}

function imageMarkup(layer, image) {
  if (!image || !/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(image.src)) return '';
  const fit = imageFits[layer.fit ?? 'contain'];
  const url = escaped(image.src);
  if (!layer.crop) return `<image ${box(layer)} href="${url}" preserveAspectRatio="${fit}"/>`;
  const { left, top, right, bottom } = layer.crop;
  const { width, height } = image;
  const crop = [left * width / 100, top * height / 100, (100 - left - right) * width / 100, (100 - top - bottom) * height / 100];
  return `<svg ${box(layer)} viewBox="${crop.join(' ')}" preserveAspectRatio="${fit}" overflow="hidden"><image width="${width}" height="${height}" href="${url}"/></svg>`;
}

function usesBackdrop(layer) {
  if (layer.kind === 'adjustment') return false;
  return layoutEffects(layer).some(effect => effect.enabled !== false && !foregroundEffect(effect)) ||
    layer.kind === 'group' && layer.children.some(child => !child.hidden && usesBackdrop(child));
}

function layerBlend(layer) {
  return blendModes.includes(layer.blend) ? layer.blend : layer.kind === 'group' ? 'pass-through' : 'normal';
}

function passesThrough(layer) {
  return layer.kind === 'group' && layerBlend(layer) === 'pass-through';
}

function usesBlendBackdrop(layer) {
  return layer.kind !== 'adjustment' && (layerBlend(layer) === 'plus-darker' ||
    passesThrough(layer) && ((layer.opacity ?? 100) < 100 || layoutEffects(layer).some(effect => effect.enabled !== false) ||
      layer.children.some(child => !child.hidden && usesBlendBackdrop(child))));
}

export const layoutCanvasId = 'layout-free-canvas';

export function layoutCanvas(items = []) {
  return { id: layoutCanvasId, name: 'Canvas', x: 0, y: 0, width: 1920, height: 1080, fill: '#ffffff', transparent: true, items };
}

export function artworkBounds(layer) {
  const angle = (layer.rotation ?? 0) * Math.PI / 180;
  const width = Math.abs(Math.cos(angle) * layer.width) + Math.abs(Math.sin(angle) * layer.height);
  const height = Math.abs(Math.sin(angle) * layer.width) + Math.abs(Math.cos(angle) * layer.height);
  return { x: layer.x + (layer.width - width) / 2, y: layer.y + (layer.height - height) / 2, width, height };
}

export function paintLayoutFrame(frame, images, prefix, preview = false, viewport) {
  let next = 0;
  const definitions = [];
  const key = () => `${escaped(prefix)}-${++next}`;
  function paintAttributes(attribute, value, bounds) {
    if (value === 'none') return ` ${attribute}="none"`;
    let color = paintColor(value);
    if (typeof value !== 'string' && value.kind !== 'solid') {
      const id = key();
      definitions.push(paintDefinition(value, id, bounds));
      color = `url(#${id})`;
    }
    const opacity = paintOpacity(value);
    return ` ${attribute}="${color}"${opacity === 100 ? '' : ` ${attribute}-opacity="${opacity / 100}"`}`;
  }
  function clip(layer) {
    const id = key();
    definitions.push(`<clipPath id="${id}">${shape(layer, `transform="${layerTransform(layer)}"`)}</clipPath>`);
    return id;
  }
  function inverseTransform(layer) {
    if (layer.kind === 'group' || layer.kind === 'boolean') return `translate(${-layer.x} ${-layer.y})`;
    const cx = layer.x + layer.width / 2;
    const cy = layer.y + layer.height / 2;
    return `translate(${cx} ${cy}) scale(${layer.flipX ? -1 : 1} ${layer.flipY ? -1 : 1}) rotate(${-(layer.rotation ?? 0)}) translate(${-cx} ${-cy})`;
  }
  function createFilter(bounds, effects, strength = 100, blend = 'normal') {
    if (!effects.length || !strength) return;
    const id = key();
    const filter = effectFilter(id, bounds, effects, strength, blend);
    if (!filter) return;
    definitions.push(filter);
    return id;
  }
  function wrapFilter(body, id) {
    return id ? `<g filter="url(#${id})">${body}</g>` : body;
  }
  function darkerFilter(scope, snapshot) {
    const id = key();
    definitions.push(`<filter id="${id}" filterUnits="userSpaceOnUse" ${box(scope)} color-interpolation-filters="sRGB">` +
      `<feImage href="#${snapshot}" ${box(scope)} preserveAspectRatio="none" result="backdrop"/>` +
      plusDarker('SourceGraphic', 'backdrop', 'plus-darker', true) + '</filter>');
    return id;
  }
  function passThroughGroup(coverage, backdrop, scope) {
    const id = key();
    const backdropId = key();
    const coverageId = key();
    definitions.push(
      `<g id="${backdropId}"><rect ${box(scope)} fill="transparent"/>${backdrop}</g>`,
      `<g id="${coverageId}"><rect ${box(scope)} fill="transparent"/>${coverage}</g>`,
      `<filter id="${id}" filterUnits="userSpaceOnUse" ${box(scope)} color-interpolation-filters="sRGB">` +
      `<feImage href="#${backdropId}" ${box(scope)} preserveAspectRatio="none" result="backdrop"/>` +
      `<feImage href="#${coverageId}" ${box(scope)} preserveAspectRatio="none" result="coverage"/>` +
      '<feComposite in="backdrop" in2="coverage" operator="out" result="untouched"/>' +
      '<feComposite in="SourceGraphic" in2="untouched" operator="arithmetic" k2="1" k3="-1"/>' +
      '</filter>',
    );
    // The group mixes against a copy of the lower artwork. Subtract its
    // unoccluded part before overlaying the group at the requested opacity.
    return markup => wrapFilter(`<g pointer-events="none">${backdrop}</g>${markup}`, id);
  }
  function booleanArtwork(layer, scope) {
    const local = { ...scope, x: scope.x - layer.x, y: scope.y - layer.y };
    const region = box(local);
    const viewport = box({ ...local, x: 0, y: 0 });
    const layers = layer.children.map(operand => {
      const id = key();
      const { markup } = paintLayers([operand], '', local);
      definitions.push(`<g id="${id}"><rect ${viewport} fill="transparent"/>` +
        `<g transform="translate(${-local.x} ${-local.y})">${markup}</g></g>`);
      return id;
    });
    const filter = key();
    const operator = booleanComposites[layer.operation];
    const reverse = operator === 'over' || operator === 'xor';
    definitions.push(`<filter id="${filter}" filterUnits="userSpaceOnUse" ${region} color-interpolation-filters="sRGB">` +
      `<feImage href="#${layers[0]}" ${region} preserveAspectRatio="none" result="lower"/>` +
      `<feImage href="#${layers[1]}" ${region} preserveAspectRatio="none" result="upper"/>` +
      `<feComposite in="${reverse ? 'upper' : 'lower'}" in2="${reverse ? 'lower' : 'upper'}" operator="${operator}"/>` +
      '</filter>');
    return wrapFilter(`<rect ${region} fill="transparent" pointer-events="none"/>`, filter);
  }
  function textArtwork(layer, fill, stroke) {
    const size = layer.fontSize ?? Math.max(12, layer.height * .18);
    const { x, y, width, height, typography } = layer;
    if (!typography) {
      const lines = String(layer.text).slice(0, 240).split(/\r?\n/);
      const content = lines.length === 1 ? escaped(lines[0]) : lines.map((line, index) =>
        `<tspan x="${x}" y="${y + size * (1 + 1.2 * index)}">${escaped(line)}</tspan>`).join('');
      return `<text x="${x}" y="${y + size}" font-family="Arial,sans-serif" font-size="${size}"${fill}${stroke}>${content}</text>`;
    }
    const { lines, baseline, lineHeight } = layer.textLines ?? {
      lines: String(layer.text).slice(0, layoutTextLimit).split(/\r\n?|\n/), baseline: size, lineHeight: typography.lineHeight ?? size * 1.2,
    };
    const horizontal = { left: [0, 'start'], center: [.5, 'middle'], right: [1, 'end'] }[typography.horizontal];
    const vertical = { top: 0, middle: .5, bottom: 1 }[typography.vertical];
    const tx = x + horizontal[0] * width;
    const first = y + baseline + (height - lines.length * lineHeight) * vertical;
    const content = lines.map((line, index) =>
      `<tspan x="${tx}" y="${first + index * lineHeight}">${escaped(line)}</tspan>`).join('');
    const text = `<text xml:space="preserve" text-anchor="${horizontal[1]}" font-family="${escaped(layoutFontFamily(typography.family))}"` +
      ` font-weight="${typography.weight}" font-style="${typography.italic ? 'italic' : 'normal'}" font-size="${size}"` +
      ` letter-spacing="${size * typography.letterSpacing / 100}"${fill}${stroke}>${content}</text>`;
    return typography.sizing === 'fixed' ? `<g clip-path="url(#${clip({ ...layer, rotation: 0, flipX: false, flipY: false })})">${text}</g>` : text;
  }
  function paintLayer(layer, id, lowerLayers, blendBackdrop, scope) {
    const selected = preview ? ` data-layout-layer="${escaped(layer.id)}"` : '';
    const opacity = layer.opacity ?? 100;
    const blend = layerBlend(layer);
    const nativeBlend = ['pass-through', 'plus-darker'].includes(blend) ? 'normal' : blend;
    const isolation = layer.kind === 'group' && blend !== 'pass-through' ? ';isolation:isolate' : '';
    const transform = layerTransform(layer);
    const active = layoutEffects(layer).filter(effect => effect.enabled !== false);
    const foreground = active.filter(foregroundEffect);
    const backdrop = active.filter(effect => !foregroundEffect(effect));
    const glass = backdrop.some(effect => effect.kind === 'glass');
    const style = ` transform="${transform}" opacity="${opacity / 100}" style="mix-blend-mode:${nativeBlend}${isolation}"`;
    const area = layer.kind === 'group' || layer.kind === 'boolean' ? { ...layer, x: 0, y: 0 } : layer;
    const foregroundFilter = createFilter(area, foreground);
    const fill = layer.fillEnabled === false ? 'none' : layer.fill;
    // An SVG line or open path can have an empty object bounding box on one axis.
    const strokeBounds = layer.kind === 'line' || layer.kind === 'path' && !layer.closed ? layer : undefined;
    const stroke = layer.stroke && layer.stroke.width > 0 ? paintAttributes('stroke', layer.stroke.color, strokeBounds) + ` stroke-width="${layer.stroke.width}"` : '';
    let body;
    let groupSample;
    if (layer.kind === 'boolean') {
      body = booleanArtwork(layer, scope);
    } else if (layer.kind === 'group') {
      const inverse = inverseTransform(layer);
      const localScope = { ...scope, x: scope.x - layer.x, y: scope.y - layer.y };
      const groupBackdrop = blendBackdrop && passesThrough(layer) ? `<g transform="${inverse}"><use href="#${blendBackdrop}"/></g>` : '';
      const children = paintLayers(layer.children, `<g transform="${inverse}">${lowerLayers}</g>`,
        localScope, groupBackdrop);
      body = children.markup;
      groupSample = children.sample;
      if (groupBackdrop && opacity > 0 && (opacity < 100 || foregroundFilter || glass)) {
        const composite = passThroughGroup(groupSample, groupBackdrop, localScope);
        body = composite(body);
        groupSample = composite(groupSample);
      }
    } else if (layer.kind === 'line' || layer.kind === 'arrow') {
      body = lineMarkup(layer, stroke || paintAttributes('stroke', fill, strokeBounds) + ' stroke-width="2"');
    } else if (layer.kind === 'path') {
      const points = layer.points.map(point => `${layer.x + point.x * layer.width} ${layer.y + point.y * layer.height}`).join(' L');
      body = `<path d="M${points}${layer.closed ? ' Z' : ''}"${paintAttributes('fill', layer.closed ? fill : 'none')}${stroke}/>`;
    } else if (layer.kind === 'text') {
      body = textArtwork(layer, paintAttributes('fill', fill), stroke);
    } else if (layer.kind === 'image' || layer.kind === 'video') {
      const content = imageMarkup(layer, images.get(layer.source));
      body = content && layer.radius ? `<g clip-path="url(#${clip({ ...layer, rotation: 0, flipX: false, flipY: false })})">${content}</g>` : content;
      if (!body && preview) body = shape(layer, 'fill="#e5e0d8"');
      if (stroke) body += shape(layer, `fill="none"${stroke}`);
    } else {
      body = shape(layer, paintAttributes('fill', fill) + stroke);
    }
    let underlay = '';
    if (backdrop.length) {
      const maskId = key();
      const silhouette = layoutMaskKinds.includes(layer.kind) || ['image', 'video', 'group'].includes(layer.kind) ? shape(area, 'fill="white"') : body;
      definitions.push(`<mask id="${maskId}" mask-type="alpha" maskUnits="userSpaceOnUse" ${box(area)}>${silhouette}</mask>`);
      const source = `<g transform="${inverseTransform(layer)}">${lowerLayers}</g>`;
      underlay = `<g pointer-events="none" mask="url(#${maskId})">${wrapFilter(source, createFilter(area, backdrop))}</g>`;
    }
    const target = !preview || layer.kind === 'group' ? '' :
      layer.kind === 'line' || layer.kind === 'arrow'
        ? lineMarkup(layer, ' stroke="transparent" stroke-width="9" vector-effect="non-scaling-stroke" pointer-events="stroke"')
        : `<rect ${box(area)} fill="transparent" pointer-events="all"/>`;
    const painted = wrapFilter(body, foregroundFilter);
    const artwork = glass ? `<g opacity=".18">${painted}</g>` : painted;
    if (!lowerLayers) return { markup: `<g id="${id}"${style}${selected}>${target}${artwork}</g>`, source: id };

    // Use the painted artwork as a backdrop source without recursively reapplying other backdrop filters.
    const source = key();
    if (groupSample !== undefined) {
      const sampled = wrapFilter(groupSample, foregroundFilter);
      const tint = glass ? `<g opacity=".18">${sampled}</g>` : sampled;
      definitions.push(`<g id="${source}"${style}>${tint}</g>`);
      return { markup: `<g id="${id}"${style}${selected}>${target}${underlay}${artwork}</g>`, source };
    }
    const content = key();
    definitions.push(`<g id="${source}"${style}><use href="#${content}"/></g>`);
    return { markup: `<g id="${id}"${style}${selected}>${target}${underlay}<g id="${content}">${artwork}</g></g>`, source };
  }
  function compose(parts, channel) {
    let mask;
    let output = '';
    for (const part of parts) {
      if (mask !== part.mask) {
        if (mask) output += '</g>';
        mask = part.mask;
        if (mask) output += `<g clip-path="url(#${mask})">`;
      }
      output += part[channel];
    }
    if (mask) output += '</g>';
    return output;
  }
  function paintLayers(items, inherited, scope, blendInherited = inherited) {
    let activeMask;
    let parts = [];
    for (const layer of items) {
      if (layer.hidden) continue;
      if (layer.mask && layoutMaskKinds.includes(layer.kind)) {
        activeMask = clip(layer);
      } else if (layer.kind === 'adjustment') {
        if (!parts.length) continue;
        const effects = layoutEffects(layer).filter(effect => effect.enabled !== false);
        const filter = createFilter(scope, effects, layer.opacity ?? 100, layerBlend(layer));
        if (filter) parts = [{
          markup: wrapFilter(compose(parts, 'markup'), filter),
          sample: wrapFilter(compose(parts, 'sample'), filter),
        }];
      } else {
        const id = key();
        const needsBackdrop = usesBackdrop(layer);
        let before = '';
        if (needsBackdrop) {
          const snapshot = key();
          definitions.push(`<g id="${snapshot}">${inherited}${compose(parts, 'sample')}</g>`);
          before = `<use href="#${snapshot}"/>`;
        }
        let blendBackdrop;
        if (usesBlendBackdrop(layer)) {
          blendBackdrop = key();
          // Include the full viewport so feImage resolves the backdrop in the layer's coordinate space.
          definitions.push(`<g id="${blendBackdrop}"><rect ${box(scope)} fill="transparent"/>${blendInherited}${compose(parts, 'sample')}</g>`);
        }
        const painted = paintLayer(layer, id, before, blendBackdrop, scope);
        const filter = layerBlend(layer) === 'plus-darker' ? darkerFilter(scope, blendBackdrop) : undefined;
        parts.push({ markup: wrapFilter(painted.markup, filter), sample: wrapFilter(`<use href="#${painted.source}"/>`, filter), mask: activeMask });
      }
    }
    return { markup: compose(parts, 'markup'), sample: compose(parts, 'sample') };
  }
  const framePaint = frame.transparent ? 'transparent' : frame.fill;
  const free = frame.id === layoutCanvasId;
  const background = free ? '' : `<rect width="${frame.width}" height="${frame.height}"${paintAttributes('fill', framePaint)}/>`;
  const bounds = free ? frame.items.filter(item => !item.hidden && item.kind !== 'adjustment').map(artworkBounds) : [];
  const x = Math.min(0, ...bounds.map(item => item.x));
  const y = Math.min(0, ...bounds.map(item => item.y));
  const layers = paintLayers(frame.items, background, viewport ?? { x, y,
    width: Math.max(frame.width, ...bounds.map(item => item.x + item.width)) - x,
    height: Math.max(frame.height, ...bounds.map(item => item.y + item.height)) - y });
  return `<defs>${definitions.join('')}</defs><g style="isolation:isolate">` +
    `${background}${layers.markup}</g>`;
}
