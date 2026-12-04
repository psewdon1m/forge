import { execFile } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { ffmpeg, runWorkflowMedia as media } from './media-decoder.mjs';
import { clipEpsilon, timelineLayout, timelineSegments } from './editor-timeline-placement.mjs';
import { nvencExecutable } from './video-acceleration.mjs';
import { whiteBalanceCoefficients } from './live-editor-white-balance.mjs';

const encoders = {
  jpeg: ['-c:v', 'mjpeg', '-q:v', '2'], png: ['-c:v', 'png'], webp: ['-c:v', 'libwebp', '-lossless', '1'],
  tiff: ['-c:v', 'tiff'],
  mp4: ['-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
  mov: ['-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
  mkv: ['-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  webm: ['-c:v', 'libvpx-vp9', '-crf', '23', '-b:v', '0', '-cpu-used', '4', '-c:a', 'libopus'],
};
const videoFormats = new Set(['mp4', 'mov', 'mkv', 'webm']);
const probe = promisify(execFile);

export function editorMedia(format) {
  return Object.hasOwn(encoders, format);
}

function amount(recipe, key, min, max, fallback = 0) {
  const value = recipe[key] ?? fallback;
  if (!Number.isFinite(value) || value < min || value > max) throw new Error('Invalid ' + key + ' adjustment.');
  return value;
}

function color(recipe, key) {
  const value = recipe[key] ?? '#808080';
  if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) throw new Error('Choose an RGB color.');
  return [1, 3, 5].map(offset => (parseInt(value.slice(offset, offset + 2), 16) - 128) / 512);
}

function grainFilter(graph, input, output, grain, id, animated) {
  const label = suffix => '[' + id + suffix + ']';
  const field = label('field');
  const base = label('base');
  const reference = grain.size > 1 ? label('reference') : '';
  const tone = grain.threshold > 0 ? label('tone') : '';
  const original = tone ? label('original') : '';
  const branches = [base, field, reference, tone, original].filter(Boolean);
  graph.push(input + 'format=gbrp,split=' + branches.length + branches.join(''));

  const reduced = reference ? `scale=w=ceil(iw/${grain.size}):h=ceil(ih/${grain.size}):flags=neighbor,` : '';
  const neutral = grain.colored ? 'lutrgb=r=128:g=128:b=128' : 'format=gray,lut=y=128';
  const samples = label('samples');
  // Keep the noise filter grayscale in monochrome mode before expanding the texture to RGB.
  const colorSpace = grain.colored ? 'format=gbrp' : 'format=gray,format=gbrp';
  const flags = animated ? 't+u' : 'u';
  graph.push(field + reduced + neutral + ',noise=alls=' + grain.strength + ':allf=' + flags + ',' + colorSpace + samples);
  const texture = reference ? label('texture') : samples;
  if (reference) graph.push(samples + reference + 'scale=w=ref_w:h=ref_h:flags=bilinear' + texture);

  const mixed = tone ? label('mixed') : output;
  graph.push(base + texture + 'blend=all_mode=grainmerge' + mixed);
  if (tone) {
    const mask = label('mask');
    // Use the same 10 percentage point fade-in above the threshold as the live preview.
    graph.push(tone + `format=gray,lut=y='255*clip((val-${grain.threshold * 255})/25.5,0,1)',format=gbrp` + mask);
    graph.push(original + mixed + mask + 'maskedmerge' + output);
  }
}

function timelineClips(recipe, video) {
  const { clips } = recipe;
  if (clips === undefined) return;
  if (!video || !Array.isArray(clips) || !clips.length || clips.length > 96) throw new Error('Choose between 1 and 96 video clips.');
  const ranges = clips.map(clip => {
    if (!clip || !Number.isFinite(clip.start) || !Number.isFinite(clip.end) || clip.end > Number.MAX_SAFE_INTEGER ||
        clip.start < 0 || clip.end - clip.start < clipEpsilon ||
        (clip.at !== undefined && (!Number.isFinite(clip.at) || clip.at < 0 || clip.at + (clip.end - clip.start) > Number.MAX_SAFE_INTEGER)) ||
        (clip.muted !== undefined && typeof clip.muted !== 'boolean') ||
        (clip.track !== undefined && ![1, 2, 3].includes(clip.track)) ||
        (clip.videoHidden !== undefined && typeof clip.videoHidden !== 'boolean')) throw new Error('The video timeline contains an invalid clip.');
    const audio = clip.audio;
    if (audio !== undefined && audio !== false && (!audio || !Number.isFinite(audio.start) || !Number.isFinite(audio.end) ||
        !Number.isFinite(audio.at) || audio.at < 0 || audio.start < 0 || audio.end - audio.start < clipEpsilon ||
        audio.at + (audio.end - audio.start) > Number.MAX_SAFE_INTEGER || audio.end > Number.MAX_SAFE_INTEGER ||
        (audio.track !== undefined && ![1, 2].includes(audio.track)) ||
        (audio.muted !== undefined && typeof audio.muted !== 'boolean') ||
        (audio.volume !== undefined && (!Number.isFinite(audio.volume) || audio.volume < 0 || audio.volume > 2)))) {
      throw new Error('The video timeline contains an invalid audio clip.');
    }
    const edits = mediaAdjustments(clip.adjustments === undefined ? recipe : clip.adjustments, false);
    return { ...clip, adjustments: { ...clip.adjustments, volume: edits.volume }, muted: Boolean(clip.muted), edits };
  });
  const layout = timelineLayout(ranges);
  const duration = Math.max(0, ...layout.items.filter(clip => !clip.videoHidden)
    .map(clip => clip.offset + (clip.end - clip.start)));
  if (!duration) throw new Error('Keep at least one video clip.');
  const cuts = [];
  for (const segment of timelineSegments(layout)) {
    if (segment.offset >= duration - clipEpsilon) break;
    const length = Math.min(segment.end, duration) - segment.offset;
    if (segment.index === undefined) {
      cuts.push({ gap: length });
      continue;
    }
    const clip = layout.items[segment.index];
    const start = clip.start + (segment.offset - clip.offset);
    const tail = clip.offset + (clip.end - clip.start) - segment.end;
    const end = tail < clipEpsilon ? clip.end : clip.end - tail;
    const prior = cuts.at(-1);
    const { geometry, rotation, insets, filters, grain } = clip.edits;
    const edits = { geometry, rotation, insets, filters, grain };
    if (prior && Math.abs(prior.end - start) < clipEpsilon && isDeepStrictEqual(prior.edits, edits)) prior.end = end;
    else cuts.push({ start, end, edits });
  }
  const audio = [1, 2].map(track => {
    const clips = [];
    for (const segment of timelineSegments(layout, track)) {
      if (segment.offset >= duration - clipEpsilon) break;
      if (segment.index === undefined) continue;
      const span = layout.items[segment.index].audioSpan;
      const start = span.start + (segment.offset - span.offset);
      const tail = span.offset + (span.end - span.start) - Math.min(segment.end, duration);
      const end = tail < clipEpsilon ? span.end : span.end - tail;
      const gain = span.muted ? 0 : span.volume;
      const previous = clips.at(-1);
      if (previous && previous.gain === gain && Math.abs(previous.end - start) < clipEpsilon &&
          Math.abs(previous.offset + (previous.end - previous.start) - segment.offset) < clipEpsilon) previous.end = end;
      else clips.push({ start, end, offset: segment.offset, gain });
    }
    return clips;
  }).filter(track => track.length);
  return { picture: cuts, audio, duration };
}

export function sameTimelineRender(before, after) {
  if (!Array.isArray(before?.clips) || !Array.isArray(after?.clips)) return false;
  return isDeepStrictEqual(timelineClips(before, true), timelineClips(after, true));
}

function timelineFrameSize(stream, normalize) {
  let { width, height } = stream;
  let [numerator, denominator] = (stream.sample_aspect_ratio ?? '').split(':').map(Number);
  const rotation = stream.side_data_list?.find(side => Number.isFinite(side.rotation))?.rotation ?? 0;
  if (Math.abs(rotation % 180) === 90) {
    [width, height] = [height, width];
    [numerator, denominator] = [denominator, numerator];
  }
  const squarePixels = normalize && numerator > 0 && denominator > 0 && numerator !== denominator;
  return { width: squarePixels ? Math.ceil(width * numerator / denominator) : width, height, squarePixels };
}

function timelineClipSize({ width, height }, { rotation, insets }) {
  const angle = rotation * Math.PI / 180;
  const cosine = Math.abs(Math.cos(angle));
  const sine = Math.abs(Math.sin(angle));
  const rotatedWidth = Math.ceil(width * cosine + height * sine - 1e-7);
  const rotatedHeight = Math.ceil(width * sine + height * cosine - 1e-7);
  const [top, right, bottom, left] = insets;
  return {
    width: Math.max(1, Math.trunc(rotatedWidth * (1 - left - right) + 1e-7)),
    height: Math.max(1, Math.trunc(rotatedHeight * (1 - top - bottom) + 1e-7)),
  };
}

async function encodeVideo(input, output, format, options, cwd, signal, acceleration, onProgress, outputDuration, onBackend) {
  const software = ffmpeg();
  const hardware = acceleration && await nvencExecutable(software, cwd, true);
  signal?.throwIfAborted();
  const outputOptions = encoders[format];
  const h264 = format === 'mp4' || format === 'mov' || format === 'mkv';
  const nvenc = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0',
    ...outputOptions.slice(6)];
  const attempts = hardware ? [
    ...(h264 ? [['nvenc-cuda', ['-hwaccel', 'cuda'], nvenc], ['nvenc', [], nvenc]] : []),
    ['cpu-cuda', ['-hwaccel', 'cuda'], outputOptions],
  ] : [];
  for (const [backend, decoding, encoding] of attempts) {
    try {
      onBackend?.(backend, attempts[0][0] !== backend);
      onProgress?.(0);
      await media(['-protocol_whitelist', 'file', ...decoding, '-i', input, ...options, ...encoding, output],
        cwd, onProgress, hardware, signal, outputDuration);
      return;
    } catch {
      await unlink(output).catch(error => { if (error.code !== 'ENOENT') throw error; });
      signal?.throwIfAborted();
    }
  }
  onBackend?.('cpu', acceleration);
  onProgress?.(0);
  await media(['-protocol_whitelist', 'file', '-i', input, ...options, ...outputOptions, output],
    cwd, onProgress, software, signal, outputDuration);
}

async function renderTimeline(input, output, format, { picture: clips, audio, duration: outputDuration }, cwd, signal, acceleration, onProgress, onBackend) {
  const executable = ffmpeg();
  if (!executable) throw new Error('FFmpeg is required for this media format.');
  const ffprobe = process.env.FORGE_METADATA_FFPROBE ?? path.join(path.dirname(executable),
    process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const { SystemRoot, WINDIR } = process.env;
  const { stdout } = await probe(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file',
    '-show_entries', 'stream=codec_type,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,sample_rate,channels,channel_layout:stream_side_data=rotation:format=duration',
    '-of', 'json', input],
  { cwd, windowsHide: true, signal, timeout: 5000, maxBuffer: 128 * 1024, env: { SystemRoot, WINDIR } });
  const details = JSON.parse(stdout);
  const duration = Number(details.format?.duration);
  const ranges = clips.filter(clip => !clip.gap);
  const sourceEnd = Math.max(0, ...ranges.map(clip => clip.end), ...audio.flat().map(clip => clip.end));
  if (Number.isFinite(duration) && sourceEnd > duration + .002) throw new Error('A clip extends beyond the video.');
  const first = ranges[0];
  const streams = details.streams?.filter(stream => stream.codec_type === 'audio') ?? [];
  const originalSound = audio.length === 1 && audio[0].length === 1 &&
    audio[0][0].start === 0 && audio[0][0].offset === 0 &&
    Math.abs(audio[0][0].end - duration) < .002 && audio[0][0].gain === 1;
  if (clips.length === 1 && first?.start === 0 && Math.abs(first.end - duration) < .002 &&
      !first.edits.geometry.length && !first.edits.filters.length && !first.edits.grain && (!streams.length || originalSound)) return false;
  const gaps = clips.filter(clip => clip.gap);
  const normalizeGeometry = gaps.length > 0 || ranges.some(clip => !isDeepStrictEqual(clip.edits.geometry, first.edits.geometry));
  const videoStream = details.streams?.find(stream => stream.codec_type === 'video');
  if (!videoStream?.width || !videoStream?.height) throw new Error('Could not read the video frame size.');
  const sourceSize = timelineFrameSize(videoStream, normalizeGeometry);
  const even = dimension => Math.ceil(dimension / 2) * 2;
  const sizes = ranges.length ? ranges.map(clip => timelineClipSize(sourceSize, clip.edits)) : [sourceSize];
  const width = normalizeGeometry && even(Math.max(...sizes.map(size => size.width)));
  const height = normalizeGeometry && even(Math.max(...sizes.map(size => size.height)));
  const frameRate = [videoStream.avg_frame_rate, videoStream.r_frame_rate].find(rate => /^[1-9]\d*\/[1-9]\d*$/.test(rate)) ?? '30';
  const pad = normalizeGeometry
    ? 'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,setsar=1'
    : 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
  const graph = [];
  const split = (source, id, prepare, count, filter = 'split') => {
    if (!count) return [];
    const names = Array.from({ length: count }, (_, index) => '[' + id + index + ']');
    if (count > 1) graph.push(source + prepare + filter + '=' + count + names.join(''));
    else if (prepare) graph.push(source + prepare.slice(0, -1) + names[0]);
    else return [source];
    return names;
  };
  const picture = split('[0:v:0]', 'partv', sourceSize.squarePixels ? 'scale=' + sourceSize.width + ':ih,setsar=1,' : '', ranges.length);
  let pictureIndex = 0;
  const frames = clips.map(({ start, end, edits, gap }, index) => {
    const interval = '=start=' + (gap ? 0 : start) + ':end=' + (gap || end);
    const frame = '[v' + index + ']';
    if (gap) graph.push('color=c=black:s=' + width + 'x' + height + ':r=' + frameRate + ':d=' + gap + frame);
    else {
      const source = picture[pictureIndex++];
      const filters = ['trim' + interval, 'setpts=PTS-STARTPTS', ...edits.geometry, ...edits.filters];
      if (edits.grain) {
        const input = '[grainIn' + index + ']';
        const output = '[grainOut' + index + ']';
        graph.push(source + filters.join(',') + input);
        grainFilter(graph, input, output, edits.grain, 'grain' + index, true);
        graph.push(output + pad + frame);
      } else graph.push(source + [...filters, pad].join(',') + frame);
    }
    const clock = '[clock' + index + ']';
    graph.push('anullsrc=r=48000:cl=mono:d=' + (gap || end - start) + clock);
    return frame + clock;
  });
  graph.push(frames.join('') + 'concat=n=' + clips.length + ':v=1:a=1[picture][clock];[clock]anullsink');
  const audioMaps = !audio.length ? [] : streams.map((stream, channel) => {
    const source = split('[0:a:' + channel + ']', 'parta' + channel + '_',
      'aresample=async=1:first_pts=0,apad=whole_dur=' + sourceEnd + ',', audio.flat().length, 'asplit');
    const rate = Number(stream.sample_rate) || 48000;
    const layout = /^[\w.()+-]+$/.test(stream.channel_layout ?? '') ? stream.channel_layout
      : (Number(stream.channels) || 2) + 'c';
    let input = 0;
    const lanes = audio.map((track, lane) => {
      const parts = [];
      let cursor = 0;
      function addSilence(until) {
        if (until - cursor < clipEpsilon) return;
        const blank = '[blank' + channel + '_' + lane + '_' + parts.length + ']';
        graph.push('anullsrc=r=' + rate + ':cl=' + layout + ':d=' + (until - cursor) + blank);
        parts.push(blank);
      }
      for (const { start, end, offset, gain } of track) {
        addSilence(offset);
        const label = '[a' + channel + '_' + input + ']';
        graph.push(source[input++] + 'atrim=start=' + start + ':end=' + end + ',asetpts=PTS-STARTPTS' +
          (gain !== 1 ? ',volume=' + gain : '') + label);
        parts.push(label);
        cursor = offset + (end - start);
      }
      addSilence(outputDuration);
      const label = '[lane' + channel + '_' + lane + ']';
      graph.push(parts.join('') + 'concat=n=' + parts.length + ':v=0:a=1' + label);
      return label;
    });
    const label = '[audio' + channel + ']';
    graph.push(lanes.join('') + (lanes.length > 1 ? 'amix=inputs=' + lanes.length + ':normalize=0:duration=longest,' : '') +
      'atrim=duration=' + outputDuration + label);
    return label;
  });
  const script = output + '.filters';
  try {
    await writeFile(script, graph.join(';'), { flag: 'wx' });
    await encodeVideo(input, output, format, ['-filter_complex_threads', '2',
      '-/filter_complex', script, '-map', '[picture]', ...audioMaps.flatMap(label => ['-map', label]),
      '-fps_mode', 'vfr'], cwd, signal, acceleration, onProgress, outputDuration, onBackend);
    return true;
  } finally {
    await unlink(script).catch(() => {});
  }
}

function mediaAdjustments(recipe, alpha) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) throw new Error('Invalid clip adjustments.');
  const [top, right, bottom, left] = ['top', 'right', 'bottom', 'left'].map(key => amount(recipe, key, 0, .95));
  if (top + bottom > .951 || left + right > .951) throw new Error('Leave at least five percent of each side.');
  const rotation = amount(recipe, 'rotation', -180, 180);
  const decay = amount(recipe, 'decay', 0, 1);
  const exposure = amount(recipe, 'exposure', -2, 2);
  const contrast = amount(recipe, 'contrast', -.8, 1);
  const saturation = amount(recipe, 'saturation', -1, 2);
  const temperature = amount(recipe, 'temperature', -1, 1);
  const tint = amount(recipe, 'tint', -1, 1);
  const highlights = amount(recipe, 'highlights', -1, 1);
  const shadows = amount(recipe, 'shadows', -1, 1);
  const [rh, gh, bh] = color(recipe, 'highlightColor');
  const [rs, gs, bs] = color(recipe, 'shadowColor');
  const vignette = amount(recipe, 'vignette', 0, 1);
  const sharpen = amount(recipe, 'sharpen', 0, 1.5);
  const strength = Math.round(amount(recipe, 'grain', 0, 1) * 35);
  const threshold = amount(recipe, 'grainThreshold', 0, 1);
  const size = amount(recipe, 'grainSize', 1, 12, 1);
  if (!Number.isInteger(size)) throw new Error('Invalid grain size adjustment.');
  const colored = recipe.grainColored ?? false;
  if (typeof colored !== 'boolean') throw new Error('Choose monochrome or colored grain.');
  const grain = strength && threshold < 1 ? { strength, threshold, size, colored } : undefined;
  const volume = amount(recipe, 'volume', 0, 2, 1);
  const filters = [];
  const geometry = [];
  if (rotation === 90 || rotation === -90) geometry.push('transpose=' + (rotation === 90 ? 'clock' : 'cclock'));
  else if (Math.abs(rotation) === 180) geometry.push('hflip', 'vflip');
  else if (rotation) {
    const radians = rotation * Math.PI / 180;
    geometry.push('rotate=' + radians + ':ow=ceil(rotw(' + radians + ')-1e-7):oh=ceil(roth(' + radians +
      ')-1e-7):c=' + (alpha ? 'black@0' : 'black'));
  }
  if ([recipe.flipX, recipe.flipY].some(value => value !== undefined && typeof value !== 'boolean')) {
    throw new Error('Invalid flip adjustment.');
  }
  if (recipe.flipX) geometry.push('hflip');
  if (recipe.flipY) geometry.push('vflip');
  if (top || right || bottom || left) {
    geometry.push('crop=w=max(1\\,trunc(iw*' + (1 - left - right) + '+1e-7)):h=max(1\\,trunc(ih*' + (1 - top - bottom) +
      '+1e-7)):x=trunc(iw*' + left + '+1e-7):y=trunc(ih*' + top + '+1e-7):exact=1');
  }
  if (temperature || tint) {
    const coefficients = whiteBalanceCoefficients(temperature, tint);
    const channels = ['r', 'g', 'b'].map((channel, index) =>
      channel + "='val+(" + coefficients[index] + ")*val*(1-val/maxval)'");
    filters.push('lutrgb=' + channels.join(':'));
  }
  if (exposure) filters.push('exposure=exposure=' + exposure);
  if (contrast || saturation) filters.push('eq=contrast=' + (1 + contrast) + ':saturation=' + (1 + saturation));
  if (decay || shadows || highlights) {
    filters.push("curves=master='0/" + (.14 * decay) + ' 0.25/' + (.25 + .10 * shadows + .06 * decay) +
      ' 0.75/' + (.75 + .16 * highlights) + " 1/1'");
  }
  if ([rh, gh, bh, rs, gs, bs].some(Boolean)) {
    filters.push('colorbalance=rh=' + rh + ':gh=' + gh + ':bh=' + bh +
      ':rs=' + rs + ':gs=' + gs + ':bs=' + bs + ':pl=1');
  }
  if (vignette) filters.push('vignette=angle=' + (Math.PI * vignette / 4));
  if (sharpen) filters.push('unsharp=5:5:' + sharpen);
  return { filters, geometry, rotation, insets: [top, right, bottom, left], volume, grain };
}

export async function renderEditorMedia(input, output, format, recipe, cwd, signal, acceleration = false, onProgress, onBackend) {
  if (!editorMedia(format) || !recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    throw new Error('Choose a supported photo or video.');
  }
  const video = videoFormats.has(format);
  const clips = timelineClips(recipe, video);
  if (clips) return renderTimeline(input, output, format, clips, cwd, signal, acceleration, onProgress, onBackend);
  const alpha = !video && format !== 'jpeg';
  const { filters, geometry, rotation, volume, grain } = mediaAdjustments(recipe, alpha);
  const start = amount(recipe, 'start', 0, Number.MAX_SAFE_INTEGER);
  const end = recipe.end === undefined ? undefined : amount(recipe, 'end', start, Number.MAX_SAFE_INTEGER);
  if (end === start) throw new Error('The end of the clip must follow its start.');
  const cut = recipe.cutStart !== undefined || recipe.cutEnd !== undefined;
  const cutStart = cut ? amount(recipe, 'cutStart', start, end ?? Number.MAX_SAFE_INTEGER) : 0;
  const cutEnd = cut ? amount(recipe, 'cutEnd', cutStart, end ?? Number.MAX_SAFE_INTEGER) : 0;
  if (cut && (!video || cutStart <= start || cutEnd <= cutStart || end !== undefined && cutEnd >= end)) {
    throw new Error('Choose a cut inside the kept section of the clip.');
  }
  const audioFilters = [];
  if (cut) {
    const from = cutStart - start;
    const to = cutEnd - start;
    const gap = cutEnd - cutStart;
    const keep = "='not(gte(t," + from + ')*lt(t,' + to + "))'";
    filters.unshift('select' + keep, "setpts='PTS-if(gte(T," + to + '),' + gap + "/TB,0)'");
    audioFilters.push('aselect' + keep, 'asetpts=N/SR/TB');
  }
  if (volume !== 1) audioFilters.push('volume=' + volume);
  if (!filters.length && !geometry.length && !grain && !start && end === undefined && volume === 1) return false;
  const keepAlpha = alpha && (filters.length > 0 || Boolean(grain));
  const alphaGeometry = ['format=rgba', ...geometry].join(',');
  const pad = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
  let visual;
  if (keepAlpha || grain) {
    const graph = [];
    if (keepAlpha) graph.push('[0:v:0]' + alphaGeometry + ',split[img][opacity]', '[opacity]alphaextract[alpha]');
    const source = keepAlpha ? '[img]' : '[0:v:0]';
    const effects = keepAlpha ? filters : [...geometry, ...filters];
    const prepared = effects.length ? '[prepared]' : source;
    if (effects.length) graph.push(source + effects.join(',') + prepared);
    const graded = grain ? '[graded]' : prepared;
    if (grain) grainFilter(graph, prepared, graded, grain, 'grain', video);
    if (keepAlpha) graph.push(graded + 'format=rgb24[pixels]', '[pixels][alpha]alphamerge[result]');
    else graph.push(graded + (video ? pad : 'null') + '[result]');
    visual = ['-filter_complex_threads', '2', '-filter_complex', graph.join(';'), '-map', '[result]'];
  } else {
    if (geometry.length) filters.unshift(...(alpha && rotation ? [alphaGeometry] : geometry));
    if (video) filters.push(pad);
    visual = ['-map', '0:v:0', ...(filters.length ? ['-filter_threads', '2', '-vf', filters.join(',')] : [])];
  }
  const duration = end === undefined ? undefined : end - start - (cutEnd - cutStart);
  if (video && !start) {
    await encodeVideo(input, output, format, [...(duration === undefined ? [] : ['-t', String(duration)]),
      ...visual, '-map', '0:a?', ...(audioFilters.length ? ['-af', audioFilters.join(',')] : [])], cwd, signal, acceleration, onProgress, duration, onBackend);
    return true;
  }
  if (video) onBackend?.('cpu', false);
  await media(['-protocol_whitelist', 'file', ...(start ? ['-ss', String(start)] : []), '-i', input,
    ...(duration === undefined ? [] : ['-t', String(duration)]), ...visual,
    ...(video ? ['-map', '0:a?', ...(audioFilters.length ? ['-af', audioFilters.join(',')] : [])] : ['-frames:v', '1', '-an']),
    ...encoders[format], output],
  cwd, onProgress, undefined, signal, duration);
  return true;
}
