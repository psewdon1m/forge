import { randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { grainSample } from './live-editor-grain.mjs';
import { channelNames, gaussianSigma, gradeRgb } from './live-editor-visuals.mjs';

// FFmpeg expressions are quoted at the filter boundary. All interpolated values
// come from visualEffects' finite numbers and parsed RGB bytes.
function rgbExpression(expression, alpha = 'alpha(X,Y)') {
  return 'geq=' + channelNames.map((channel, index) => channel + "='" + expression(channel, index) + "'")
    .concat("a='" + alpha + "'").join(':');
}

export function visualFilters(effects, { width, height }, alpha, lut) {
  if (!effects.active) return [];
  const filters = [alpha ? 'format=gbrap' : 'format=gbrp'];
  if (effects.warp) {
    const [distortion, squeeze, cx, cy] = effects.lens;
    const x = '((2*(X+.5)/W-1)/' + squeeze + ')';
    const y = '(2*(Y+.5)/H-1)';
    const radial = '(1+(' + distortion + ')*(' + x + '*' + x + '+' + y + '*' + y + ')/2)';
    const sourceX = '(' + x + '*(' + radial + '+(' + cx + ')*' + y + '*' + y + '))';
    const sourceY = '(' + y + '*(' + radial + '+(' + cy + ')*' + x + '*' + x + '))';
    const sample = channel => 'st(0,' + sourceX + ');st(1,' + sourceY + ');' +
      'if(gt(max(abs(ld(0)),abs(ld(1))),1),0,' + channel +
      '((ld(0)+1)*W/2-.5,(ld(1)+1)*H/2-.5))';
    filters.push(rgbExpression(channel => sample(channel), sample('alpha')));
  }
  if (effects.blur) {
    filters.push('gblur=sigma=' + gaussianSigma(effects.blur, width, height) + ':steps=6');
  }
  if (lut) filters.push('lut3d=file=' + lut + ':interp=trilinear');
  if (effects.sharp) {
    const sharp = effects.sharp;
    // Convolution uses the same four adjacent pixels as the live shader.
    const kernel = [0, -sharp, 0, -sharp, 1 + 4 * sharp, -sharp, 0, -sharp, 0]
      .map(value => Math.round(value * 1000)).join(' ');
    filters.push('convolution=' + Array(3).fill(kernel).join(':') + ':0 0 0 0 1 0 0 0 0:' +
      '0.001:0.001:0.001:1');
  }
  if (effects.finish && (effects.darkness || effects.letter.some(Boolean) || effects.pillar.some(Boolean))) {
    filters.push(finishPhoto(effects));
  }
  return filters;
}

function finishPhoto({ darkness, coverage, letter, pillar, letterColor, pillarColor }) {
  const boxes = (pair, coord, dimension) =>
    'gt(lt(' + coord + '+.5,' + dimension + '*' + pair[0] + ')+gte(' + coord + '+.5,' + dimension + '*(1-' + pair[1] + ')),0)';
  const pillarMask = boxes(pillar, 'X', 'W');
  const letterMask = boxes(letter, 'Y', 'H');
  const vignette = darkness ? 'st(0,clip((hypot(2*(X+.5)/W-1,2*(Y+.5)/H-1)/sqrt(2)-' +
    (1 - coverage) + ')/' + Math.max(.001, coverage) + ',0,1));' +
    'st(1,1-' + darkness + '*ld(0)*ld(0)*(3-2*ld(0)));' : 'st(1,1);';
  return rgbExpression((channel, index) =>
    'if(' + pillarMask + ',' + pillarColor[index] + ',if(' + letterMask + ',' + letterColor[index] +
    ',' + vignette + channel + '(X,Y)*ld(1)))', 'if(' + pillarMask + '+' + letterMask + ',255,alpha(X,Y))');
}

async function rasterGrain(graph, source, mask, effects, { width, height }, label, resources, format) {
  const { grainSize, grainColored, noise, threshold } = effects;
  const key = JSON.stringify(['grain', width, height, grainSize, grainColored, noise]);
  const file = await resources.raster(key, width, height, 'ppm', (bytes, offset, x, y) => {
    const mono = Math.round(128 + 51 * noise * grainSample(x, y, grainSize, 0));
    bytes[offset++] = mono;
    for (let c = 1; c < 3; c++) {
      bytes[offset++] = grainColored ? Math.round(128 + 51 * noise * grainSample(x, y, grainSize, c)) : mono;
    }
    return offset;
  });
  let base;
  if (mask) {
    base = label();
    const grainInput = label();
    graph.push(source + 'split' + base + grainInput);
    source = grainInput;
  }
  const texture = label(), grained = label();
  graph.push('movie=filename=' + file + ':dec_threads=1,format=' + format + texture);
  // Blend the RGB planes, keeping the input's alpha on stills.
  graph.push(source + texture + 'blend=c0_mode=grainmerge:c1_mode=grainmerge:c2_mode=grainmerge' + grained);
  if (!mask) return grained;
  const opacity = label(), mixed = label();
  graph.push(mask + "format=gray,lut=y='255*clip((val/255-" + threshold + ")*10,0,1)',format=" + format + opacity);
  graph.push(base + grained + opacity + 'maskedmerge' + mixed);
  return mixed;
}

export async function grainPhotoFilters(graph, initial, effects, size, alpha, resources) {
  let sequence = 0;
  const label = () => '[photo' + sequence++ + ']';
  const neutral = [0, 0];
  let source = label();
  const grade = visualFilters({ ...effects, finish: false }, size, alpha, await resources.lut(effects));
  graph.push('[0:v:0]' + [...initial, ...grade].join(',') + source);
  let mask;
  if (effects.threshold) {
    const graded = label();
    mask = label();
    graph.push(source + 'split' + graded + mask);
    source = graded;
  }
  if (effects.darkness) {
    const shaded = label();
    graph.push(source + finishPhoto({ ...effects, letter: neutral, pillar: neutral }) + shaded);
    source = shaded;
  }
  source = await rasterGrain(graph, source, mask, effects, size, label, resources, alpha ? 'gbrap' : 'gbrp');
  const matte = effects.letter.some(Boolean) || effects.pillar.some(Boolean);
  graph.push(source + (matte ? finishPhoto({ ...effects, darkness: 0 }) : 'null') + '[picture]');
}

export async function withVisualResources(cwd, operation) {
  const made = new Map();
  const files = [];
  async function save(extension, bytes) {
    const name = 'editor-' + randomUUID() + '.' + extension;
    files.push(name);
    await writeFile(path.join(cwd, name), bytes, { flag: 'wx' });
    return name;
  }
  async function raster(key, width, height, kind, pixel) {
    if (made.has(key)) return made.get(key);
    const channels = kind === 'ppm' ? 3 : 1;
    const wide = kind === 'pgm16';
    const bytes = Buffer.alloc(width * height * (wide ? 2 : channels));
    let offset = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      offset = pixel(bytes, offset, x, y);
    }
    const header = Buffer.from((channels === 3 ? 'P6' : 'P5') + '\n' + width + ' ' + height +
      (wide ? '\n65535\n' : '\n255\n'));
    const name = await save(channels === 3 ? 'ppm' : 'pgm', Buffer.concat([header, bytes]));
    made.set(key, name);
    return name;
  }
  async function lut(effects) {
    if (!effects.tone) return;
    const { balance, gain, mix, slope, bias, curve, shadowsColor, highlightsColor } = effects;
    const key = JSON.stringify([balance, gain, mix, slope, bias, curve, shadowsColor, highlightsColor]);
    if (made.has(key)) return made.get(key);
    const edge = 33;
    const lines = ['LUT_3D_SIZE ' + edge];
    for (let b = 0; b < edge; b++) for (let g = 0; g < edge; g++) for (let r = 0; r < edge; r++) {
      const rgb = [r, g, b].map(value => value / (edge - 1));
      lines.push(gradeRgb(rgb, effects).map(value => value.toFixed(7)).join(' '));
    }
    const name = await save('cube', lines.join('\n') + '\n');
    made.set(key, name);
    return name;
  }
  try { return await operation({ lut, raster }); }
  finally { await Promise.all(files.map(name => unlink(path.join(cwd, name)).catch(() => {}))); }
}

const clamp = value => Math.max(0, Math.min(1, value));

export async function videoVisualFilters(graph, input, output, effects, size, id, resources, tail) {
  const { width, height } = size;
  let source = input;
  let next = 0;
  const label = () => '[' + id + '_' + next++ + ']';
  function stage(filters) {
    const result = label();
    graph.push(source + filters + result);
    source = result;
  }
  function image(name, format) {
    const result = label();
    graph.push('movie=filename=' + name + ':dec_threads=1,format=' + format + result);
    return result;
  }
  const split = () => {
    const a = label(), b = label();
    graph.push(source + 'split' + a + b);
    source = a;
    return b;
  };

  stage('format=gbrp');
  if (effects.warp) {
    // The coordinates only depend on frame dimensions and lens controls. Use
    // a half-pixel grid for the native remapper instead of evaluating the
    // distortion expression separately on every RGB channel of every frame.
    const factor = width * height <= 4096 * 2160 ? 2 : 1;
    const scaled = [width * factor, height * factor];
    const [distortion, squeeze, cx, cy] = effects.lens;
    const key = JSON.stringify([width, height, effects.lens]);
    const maps = [];
    for (let axis = 0; axis < 2; axis++) {
      const file = await resources.raster(key + ':' + axis, width, height, 'pgm16', (bytes, offset, x, y) => {
        const px = ((x + .5) * 2 / width - 1) / squeeze;
        const py = (y + .5) * 2 / height - 1;
        const radial = 1 + distortion * (px * px + py * py) / 2;
        const rx = px * (radial + cx * py * py);
        const ry = py * (radial + cy * px * px);
        const value = Math.max(Math.abs(rx), Math.abs(ry)) > 1 || scaled[axis] >= 65535 ? 65535 :
          Math.min(scaled[axis] - 1, Math.floor(((axis ? ry : rx) + 1) * scaled[axis] / 2));
        return bytes.writeUInt16BE(value, offset);
      });
      maps.push(image(file, 'gray16le'));
    }
    if (factor > 1) stage('scale=' + scaled.join(':') + ':flags=bilinear');
    const mapped = label();
    graph.push(source + maps.join('') + 'remap=fill=black' + mapped);
    source = mapped;
  }

  const grade = visualFilters({ ...effects, warp: false, finish: false }, size, false, await resources.lut(effects));
  if (grade.length > 1) stage(grade.slice(1).join(','));
  const mask = effects.noise && effects.threshold ? split() : undefined;
  if (effects.darkness) {
    const { darkness, coverage } = effects;
    const key = JSON.stringify(['vignette', width, height, darkness, coverage]);
    const file = await resources.raster(key, width, height, 'pgm', (bytes, offset, x, y) => {
      const distance = Math.hypot((2 * x + 1) / width - 1, (2 * y + 1) / height - 1) / Math.SQRT2;
      const t = clamp((distance - (1 - coverage)) / Math.max(.001, coverage));
      bytes[offset] = Math.round(255 * (1 - darkness * t * t * (3 - 2 * t)));
      return offset + 1;
    });
    const shaded = label();
    graph.push(source + image(file, 'gbrp') + 'blend=all_mode=multiply' + shaded);
    source = shaded;
  }
  if (effects.noise) source = await rasterGrain(graph, source, mask, effects, size, label, resources, 'gbrp');

  const { letter, pillar, letterColor, pillarColor } = effects;
  if (letter.some(Boolean) || pillar.some(Boolean)) {
    const key = JSON.stringify(['mattes', width, height, letter, pillar, letterColor, pillarColor]);
    const bar = (position, length, sides) => position + .5 < sides[0] * length || position + .5 >= (1 - sides[1]) * length;
    const matte = (x, y) => bar(x, width, pillar) ? pillarColor : bar(y, height, letter) ? letterColor : undefined;
    const colorFile = await resources.raster(key + ':color', width, height, 'ppm', (bytes, offset, x, y) => {
      const color = matte(x, y);
      if (color) bytes.set(color, offset);
      return offset + 3;
    });
    const maskFile = await resources.raster(key + ':mask', width, height, 'pgm', (bytes, offset, x, y) => {
      bytes[offset] = matte(x, y) ? 255 : 0;
      return offset + 1;
    });
    const matteFrame = label();
    graph.push(source + image(colorFile, 'gbrp') + image(maskFile, 'gbrp') + 'maskedmerge' + matteFrame);
    source = matteFrame;
  }
  graph.push(source + tail + output);
}
