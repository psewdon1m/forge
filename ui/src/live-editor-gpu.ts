import { grainShader } from '../../apps/desktop/live-editor-grain.mjs';
import { gaussianSigma, luma, visualEffects } from '../../apps/desktop/live-editor-visuals.mjs';

export type VisualEffects = ReturnType<typeof visualEffects>;
export type EffectFrame = {
  x: number; y: number; width: number; height: number;
  rotatedWidth: number; rotatedHeight: number; sourceWidth: number; sourceHeight: number;
  rotation: number; flipX: boolean; flipY: boolean;
};
type Source = HTMLImageElement | HTMLVideoElement;

const vertexSource = '#version 300 es\nvoid main(){gl_Position=vec4(vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.,0.,1.);}';
const fragmentSource = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D picture;
uniform vec2 size, frameSize, imageSize, offset, center, rotation, mirror, direction;
uniform vec4 lens;
uniform vec3 balance, mixWeights, curve, shadows, highlights, letterColor, pillarColor;
uniform vec2 letter, pillar;
uniform float gain, slope, bias, sigma, sharpen, darkness, coverage, noise, threshold, grainSize;
uniform bool opaque, colored;
uniform int pass;
out vec4 outputColor;
vec3 grade(vec3 rgb) {
  vec3 wb = clamp(gain * (rgb + balance * rgb * (1. - rgb)), 0., 1.);
  vec3 v = clamp(slope * wb + bias + dot(wb, mixWeights), 0., 1.);
  vec3 correction = mix(curve.y + (curve.z - curve.y) * (v - .25) * 2.,
    curve.x * (1. - v * 4.) + curve.y * v * 4., lessThan(v, vec3(.25)));
  correction = mix(correction, curve.z * (4. - 4. * v), greaterThan(v, vec3(.75)));
  return clamp(v + correction + shadows * (1. - v) * (1. - v) + highlights * v * v, 0., 1.);
}
${grainShader}
bool bar(float where, vec2 widths, float nativeSize) {
  float mid = (floor(where * nativeSize) + .5) / nativeSize;
  return mid < widths.x || mid >= 1. - widths.y;
}
void main() {
  vec2 uv = gl_FragCoord.xy / size;
  if (pass == 0) {
    vec2 p = 2. * uv - 1.;
    p.x /= lens.y;
    vec2 q = p * (1. + lens.x * dot(p,p) / 2. + lens.zw * p.yx*p.yx);
    vec2 xy = ((q + 1.) * .5 * frameSize + offset - center) * mirror;
    vec2 source = vec2(rotation.x * xy.x + rotation.y * xy.y, -rotation.y * xy.x + rotation.x * xy.y) / imageSize + .5;
    bool outside = any(greaterThan(abs(q), vec2(1.))) || any(greaterThan(abs(source - .5), vec2(.5)));
    outputColor = outside ? vec4(0.,0.,0.,opaque ? 1. : 0.) : texture(picture, source);
  } else if (pass == 1) {
    float stride = max(1., 3. * sigma / 16.);
    float radius = min(16., ceil(3. * sigma / stride));
    vec4 sum = texture(picture, uv);
    float weight = 1.;
    for (float i = 1.; i <= 16.; i++) {
      if (i > radius) break;
      float d = i * stride;
      float w = exp(-.5 * pow(d / sigma, 2.));
      vec2 stepUV = d * direction / size;
      sum += w * (texture(picture, uv - stepUV) + texture(picture, uv + stepUV));
      weight += 2. * w;
    }
    outputColor = sum / weight;
  } else {
    uv.y = 1. - uv.y;
    vec4 sampleColor = texture(picture, uv);
    vec3 rgb = grade(sampleColor.rgb);
    if (sharpen > 0.) {
      vec2 stepUV = 1. / frameSize;
      vec3 around = grade(texture(picture, uv + vec2(stepUV.x, 0.)).rgb) +
        grade(texture(picture, uv - vec2(stepUV.x, 0.)).rgb) +
        grade(texture(picture, uv + vec2(0., stepUV.y)).rgb) +
        grade(texture(picture, uv - vec2(0., stepUV.y)).rgb);
      rgb = clamp(rgb + (4. * rgb - around) * sharpen, 0., 1.);
    }
    float t = clamp((length(uv * 2. - 1.) / sqrt(2.) - (1. - coverage)) / max(.001, coverage), 0., 1.);
    vec2 pixel = floor(uv * frameSize);
    float amount = noise * .20 * (threshold == 0. ? 1. : clamp((dot(rgb, vec3(${luma.join(',')})) - threshold) * 10., 0., 1.));
    rgb *= 1. - darkness * t*t*(3. - 2.*t);
    if (amount > 0.) {
      float mono = grainSample(pixel, 0u);
      vec3 textureNoise = colored ? vec3(mono, grainSample(pixel, 1u), grainSample(pixel, 2u)) : vec3(mono);
      rgb = clamp(rgb + amount * textureNoise, 0., 1.);
    }
    outputColor = bar(uv.x, pillar, frameSize.x) ? vec4(pillarColor, 1.) :
      bar(uv.y, letter, frameSize.y) ? vec4(letterColor, 1.) : vec4(rgb, sampleColor.a);
  }
}`;

export function gpuEffects(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) return;
  function shader(type: number, source: string) {
    const item = gl!.createShader(type)!;
    gl!.shaderSource(item, source);
    gl!.compileShader(item);
    if (!gl!.getShaderParameter(item, gl!.COMPILE_STATUS)) {
      const message = gl!.getShaderInfoLog(item);
      gl!.deleteShader(item);
      throw new Error(message ?? 'Could not compile the Editor effect shader.');
    }
    return item;
  }
  const program = gl.createProgram()!;
  const vertex = shader(gl.VERTEX_SHADER, vertexSource);
  const fragment = shader(gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    throw new Error('Could not link the Editor effect shader.');
  }
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  const location = (name: string) => {
    if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name));
    return uniforms.get(name) ?? null;
  };
  const float = (name: string, value: number) => gl.uniform1f(location(name), value);
  const vec = (name: string, values: number[]) => {
    const uniform = location(name);
    if (values.length === 2) gl.uniform2fv(uniform, values);
    else if (values.length === 3) gl.uniform3fv(uniform, values);
    else gl.uniform4fv(uniform, values);
  };
  const int = (name: string, value: number) => gl.uniform1i(location(name), value);
  function texture() {
    const image = gl!.createTexture();
    gl!.bindTexture(gl!.TEXTURE_2D, image);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    return image;
  }
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const original = texture();
  const buffers = [texture(), texture()];
  const target = gl.createFramebuffer();
  let width = 0, height = 0;
  let uploaded: HTMLImageElement | undefined;
  let uploadedUrl: string | undefined;

  return {
    paint(source: Source, frame: EffectFrame, effects: VisualEffects, opaque: boolean) {
      if (gl.isContextLost() || Math.max(frame.sourceWidth, frame.sourceHeight) > maxTexture) return false;
      const scale = Math.min(1, 1920 / Math.max(frame.width, frame.height));
      const w = Math.max(1, Math.round(frame.width * scale)), h = Math.max(1, Math.round(frame.height * scale));
      if (w !== width || h !== height) {
        width = canvas.width = w;
        height = canvas.height = h;
        for (const buffer of buffers) {
          gl.bindTexture(gl.TEXTURE_2D, buffer);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
      }
      gl.useProgram(program);
      gl.viewport(0, 0, w, h);
      gl.bindTexture(gl.TEXTURE_2D, original);
      if (!(source instanceof HTMLImageElement) || uploaded !== source || uploadedUrl !== source.currentSrc) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        uploaded = source instanceof HTMLImageElement ? source : undefined;
        uploadedUrl = uploaded?.currentSrc;
      }
      const angle = frame.rotation * Math.PI / 180;
      vec('size', [w, h]);
      vec('frameSize', [frame.width, frame.height]);
      vec('imageSize', [frame.sourceWidth, frame.sourceHeight]);
      vec('offset', [frame.x, frame.y]);
      vec('center', [frame.rotatedWidth / 2, frame.rotatedHeight / 2]);
      vec('rotation', [Math.cos(angle), Math.sin(angle)]);
      vec('mirror', [frame.flipX ? -1 : 1, frame.flipY ? -1 : 1]);
      vec('lens', effects.lens);
      int('opaque', opaque ? 1 : 0);
      function draw(pass: number, input: WebGLTexture | null, output: WebGLTexture | null) {
        gl!.bindFramebuffer(gl!.FRAMEBUFFER, output ? target : null);
        if (output) gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, output, 0);
        gl!.bindTexture(gl!.TEXTURE_2D, input);
        int('pass', pass);
        gl!.drawArrays(gl!.TRIANGLES, 0, 3);
      }
      draw(0, original, buffers[0]);
      if (effects.blur) {
        float('sigma', Math.max(.01, gaussianSigma(effects.blur, w, h)));
        vec('direction', [1, 0]);
        draw(1, buffers[0], buffers[1]);
        vec('direction', [0, 1]);
        draw(1, buffers[1], buffers[0]);
      }
      for (const [name, values] of Object.entries({
        balance: effects.balance, mixWeights: effects.mix, curve: effects.curve, shadows: effects.shadowsColor,
        highlights: effects.highlightsColor, letter: effects.letter, pillar: effects.pillar,
        letterColor: effects.letterColor.map(value => value / 255), pillarColor: effects.pillarColor.map(value => value / 255),
      })) vec(name, values);
      for (const [name, value] of Object.entries({
        gain: effects.gain, slope: effects.slope, bias: effects.bias, sharpen: effects.sharp,
        darkness: effects.darkness, coverage: effects.coverage, noise: effects.noise,
        threshold: effects.threshold, grainSize: effects.grainSize,
      })) float(name, value);
      int('colored', effects.grainColored ? 1 : 0);
      draw(2, buffers[0], null);
      return true;
    },
    dispose() {
      gl.deleteProgram(program);
      gl.deleteFramebuffer(target);
      for (const image of [original, ...buffers]) gl.deleteTexture(image);
    },
  };
}
