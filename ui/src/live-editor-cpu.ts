import { grainSample } from '../../apps/desktop/live-editor-grain.mjs';
import { gaussianSigma, gradeRgb, luma } from '../../apps/desktop/live-editor-visuals.mjs';
import type { EffectFrame, VisualEffects } from './live-editor-gpu';

const unit = (value: number) => Math.max(0, Math.min(1, value));

export function cpuEffects(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  const stage = document.createElement('canvas');
  const paint = stage.getContext('2d', { willReadFrequently: true })!;
  const warped = document.createElement('canvas');
  const warp = warped.getContext('2d')!;
  const padded = document.createElement('canvas');
  const extend = padded.getContext('2d')!;
  return {
    paint(source: HTMLImageElement | HTMLVideoElement, frame: EffectFrame, effects: VisualEffects, opaque: boolean) {
      const scale = Math.min(1, 640 / Math.max(frame.width, frame.height));
      const width = Math.max(1, Math.round(frame.width * scale)), height = Math.max(1, Math.round(frame.height * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = stage.width = warped.width = width;
        canvas.height = stage.height = warped.height = height;
      }
      paint.clearRect(0, 0, width, height);
      paint.save();
      paint.scale(width / frame.width, height / frame.height);
      paint.translate(frame.rotatedWidth / 2 - frame.x, frame.rotatedHeight / 2 - frame.y);
      paint.scale(frame.flipX ? -1 : 1, frame.flipY ? -1 : 1);
      paint.rotate(frame.rotation * Math.PI / 180);
      paint.drawImage(source, -frame.sourceWidth / 2, -frame.sourceHeight / 2, frame.sourceWidth, frame.sourceHeight);
      paint.restore();
      let image = paint.getImageData(0, 0, width, height);
      if (effects.warp) {
        const result = paint.createImageData(width, height);
        const [distortion, squeeze, cx, cy] = effects.lens;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const px = ((x + .5) * 2 / width - 1) / squeeze;
          const py = (y + .5) * 2 / height - 1;
          const radial = 1 + distortion * (px * px + py * py) / 2;
          const qx = px * (radial + cx * py * py), qy = py * (radial + cy * px * px);
          if (Math.max(Math.abs(qx), Math.abs(qy)) > 1) continue;
          const sx = Math.max(0, Math.min(width - 1, (qx + 1) * width / 2 - .5));
          const sy = Math.max(0, Math.min(height - 1, (qy + 1) * height / 2 - .5));
          const ix = Math.floor(sx), iy = Math.floor(sy);
          const fx = sx - ix, fy = sy - iy;
          const near = (iy * width + ix) * 4, far = (Math.min(height - 1, iy + 1) * width + ix) * 4;
          const step = ix + 1 < width ? 4 : 0;
          for (let c = 0; c < 4; c++) result.data[(y * width + x) * 4 + c] =
            (image.data[near + c] * (1 - fx) + image.data[near + c + step] * fx) * (1 - fy) +
            (image.data[far + c] * (1 - fx) + image.data[far + c + step] * fx) * fy;
        }
        image = result;
      }
      if (opaque) for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
      if (effects.blur) {
        warp.putImageData(image, 0, 0);
        const sigma = gaussianSigma(effects.blur, width, height);
        const border = Math.ceil(sigma * 3);
        padded.width = width + 2 * border;
        padded.height = height + 2 * border;
        // Repeat the end pixels so a blur does not darken an opaque frame's edge.
        const tiles = (length: number) => [[0, 1, 0, border], [0, length, border, length],
          [length - 1, 1, border + length, border]];
        for (const [sx, sw, x, w] of tiles(width)) for (const [sy, sh, y, h] of tiles(height)) {
          extend.drawImage(warped, sx, sy, sw, sh, x, y, w, h);
        }
        paint.clearRect(0, 0, width, height);
        paint.filter = 'blur(' + sigma + 'px)';
        paint.drawImage(padded, -border, -border);
        paint.filter = 'none';
        image = paint.getImageData(0, 0, width, height);
      }
      const { data } = image;
      if (effects.tone) for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = gradeRgb([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255], effects);
        data[i] = 255 * r;
        data[i + 1] = 255 * g;
        data[i + 2] = 255 * b;
      }
      const graded = effects.sharp ? data.slice() : data;
      const { letter, pillar, grainSize, threshold, noise, grainColored, darkness, coverage } = effects;
      const bar = (fiber: number, length: number, sides: number[]) => fiber < sides[0] * length || fiber >= (1 - sides[1]) * length;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const nx = (x + .5) / width, ny = (y + .5) / height;
        const px = Math.floor(nx * frame.width), py = Math.floor(ny * frame.height);
        const matte = bar(px + .5, frame.width, pillar) ? effects.pillarColor :
          bar(py + .5, frame.height, letter) ? effects.letterColor : undefined;
        if (matte) { data.set([...matte, 255], i); continue; }
        if (opaque) data[i + 3] = 255;
        if (effects.sharp) {
          const left = x > 0 ? 4 : 0, right = x + 1 < width ? 4 : 0;
          const up = y > 0 ? 4 * width : 0, down = y + 1 < height ? 4 * width : 0;
          for (let c = i; c < i + 3; c++) data[c] = graded[c] + effects.sharp *
            (4 * graded[c] - graded[c - left] - graded[c + right] - graded[c - up] - graded[c + down]);
        }
        const t = unit((Math.hypot(2 * nx - 1, 2 * ny - 1) / Math.SQRT2 - 1 + coverage) / Math.max(.001, coverage));
        const shade = 1 - darkness * t * t * (3 - 2 * t);
        const strength = noise * 51 * (threshold ? unit(((luma[0] * data[i] + luma[1] * data[i+1] + luma[2] * data[i+2]) / 255 - threshold) * 10) : 1);
        const mono = strength ? grainSample(px, py, grainSize, 0) : 0;
        for (let c = 0; c < 3; c++) {
          const grain = grainColored && strength && c ? grainSample(px, py, grainSize, c) : mono;
          data[i + c] = data[i + c] * shade + strength * grain;
        }
      }
      context.putImageData(image, 0, 0);
      return true;
    },
    dispose() {},
  };
}
