// Runs inside the isolated Site webContents. Its results are treated as untrusted.
function inspectPlayer(encode, action) {
  const visible = element => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 8 && box.height > 8 && box.bottom > 0 && box.right > 0 &&
      box.left < innerWidth && box.top < innerHeight && style.visibility === 'visible' && style.opacity !== '0';
  };
  const roots = [document];
  const videos = [];
  for (const root of roots) {
    videos.push(...root.querySelectorAll('video'));
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let count = 0, element; count < 20_000 && (element = walk.nextNode()); count++) {
      if (element.shadowRoot && roots.length < 64) roots.push(element.shadowRoot);
    }
  }
  const size = video => {
    const box = video.getBoundingClientRect();
    return Math.min(box.width, innerWidth) * Math.min(box.height, innerHeight);
  };
  const video = videos.filter(visible).sort((a, b) => Number(a.paused) - Number(b.paused) || size(b) - size(a))[0];
  const youtube = document.getElementById('movie_player');
  const player = typeof youtube?.playVideo === 'function' && typeof youtube?.pauseVideo === 'function' ? youtube : null;
  if (action) {
    if (action === 'fullscreen') {
      const host = video?.parentElement;
      if (!host) return false;
      // Keep the video inside the resizable guest view instead of Chromium's separate video fullscreen widget.
      const root = host.getRootNode();
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(':fullscreen > video { position: absolute !important; inset: 0 !important; margin: 0 !important; ' +
        'width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important; ' +
        'object-fit: contain !important; transform: none !important; }');
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      const cleanup = () => {
        if (document.fullscreenElement === host) return;
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(entry => entry !== sheet);
        document.removeEventListener('fullscreenchange', cleanup);
      };
      document.addEventListener('fullscreenchange', cleanup);
      return host.requestFullscreen().then(() => true, () => { cleanup(); return false; });
    }
    if (player) { player[action === 'play' ? 'playVideo' : 'pauseVideo'](); return true; }
    if (!video) return false;
    if (action === 'pause') { video.pause(); return true; }
    return video.play().then(() => true, () => false);
  }
  const protectedVideo = Boolean(video?.mediaKeys);
  const ready = Boolean(video && video.readyState >= 2 && video.videoWidth && video.videoHeight);
  function seconds(value) {
    return Number.isFinite(value) && value >= 0 && value < 3_600_000 ? value : undefined;
  }
  function fromTimer(value) {
    const match = String(value ?? '').slice(0, 120).match(/(?:^|\D)((?:\d{1,3}:)?\d{1,3}:[0-5]\d)(?!\d)/);
    return match && seconds(match[1].split(':').reduce((time, part) => time * 60 + Number(part), 0));
  }
  if (encode) {
    if (!ready || protectedVideo) return null;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2560 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    try {
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      return { png: canvas.toDataURL('image/png'), time: seconds(video.currentTime) };
    } catch { return null; }
  }
  const playing = Boolean(video && !video.paused && !video.ended);
  const area = video ? size(video) : 0;
  const clocks = { htmlVideo: video?.readyState >= 1 && seconds(video.currentTime) };
  if (clocks.htmlVideo === undefined || clocks.htmlVideo === false) {
    // Use only read-only entry points exposed by common web players.
    const adapters = [
      () => document.getElementById('movie_player')?.getCurrentTime?.(),
      () => globalThis.videojs?.getPlayers?.()?.[video?.id]?.currentTime?.(),
      () => typeof globalThis.jwplayer === 'function' ? globalThis.jwplayer()?.getPosition?.() : undefined,
      () => globalThis.player?.getCurrentTime?.(),
    ];
    return (async () => {
      for (const adapter of adapters) {
        try {
          const value = seconds(await Promise.race([adapter(), new Promise(resolve => setTimeout(resolve, 65))]));
          if (value !== undefined) { clocks.playerApi = value; break; }
        } catch {}
      }
      return result();
    })();
  }
  return result();

  function result() {
    if ((clocks.htmlVideo === undefined || clocks.htmlVideo === false) && clocks.playerApi === undefined) {
      const timers = document.querySelectorAll(
        '.ytp-time-current, .vjs-current-time-display, .jw-text-elapsed, [data-current-time], [role="timer"], [role="slider"][aria-valuetext]',
      );
      for (const timer of timers) {
        const label = timer.getAttribute('aria-label') ?? '';
        if (timer.getAttribute('role') === 'slider' && !/seek|time|playback|progress|timeline/i.test(label)) continue;
        const text = timer.getAttribute('aria-valuetext') ?? timer.getAttribute('data-current-time') ?? timer.textContent;
        if (/remaining|duration|total/i.test(label) || text?.trim().startsWith('-')) continue;
        const value = fromTimer(text);
        if (value != null) { clocks.accessibleClock = value; break; }
      }
    }
    let region;
    if (ready) {
      const box = video.getBoundingClientRect();
      let left = box.left, top = box.top, width = box.width, height = box.height;
      if (['contain', 'scale-down'].includes(getComputedStyle(video).objectFit)) {
        const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
        const fit = getComputedStyle(video).objectFit === 'scale-down' ? Math.min(1, scale) : scale;
        left += (width - video.videoWidth * fit) / 2;
        top += (height - video.videoHeight * fit) / 2;
        width = video.videoWidth * fit;
        height = video.videoHeight * fit;
      }
      let right = Math.min(innerWidth, left + width), bottom = Math.min(innerHeight, top + height);
      left = Math.max(0, left); top = Math.max(0, top);
      try {
        for (let context = window; context !== context.parent; context = context.parent) {
          const frame = context.frameElement;
          if (!frame) throw new Error();
          const bounds = frame.getBoundingClientRect();
          const x = bounds.left + frame.clientLeft, y = bounds.top + frame.clientTop;
          left = Math.max(0, left + x); top = Math.max(0, top + y);
          right = Math.min(context.parent.innerWidth, x + frame.clientWidth, right + x);
          bottom = Math.min(context.parent.innerHeight, y + frame.clientHeight, bottom + y);
        }
        if (right - left >= 8 && bottom - top >= 8) region = { x: left, y: top, width: right - left, height: bottom - top };
      } catch { /* A cross-origin frame can still offer its decoded frame. */ }
    }
    return { clocks, ready, playing, area, hasPlayer: Boolean(video || player), protected: protectedVideo, region };
  }
}

const clocks = ['htmlVideo', 'playerApi', 'accessibleClock'];
const sample = '(' + inspectPlayer.toString() + ')(false)';
const encode = '(' + inspectPlayer.toString() + ')(true)';
const maxPngBytes = 32 * 1024 * 1024;

async function deadline(action, milliseconds) {
  let timer;
  try {
    return await Promise.race([action(), new Promise(resolve => { timer = setTimeout(resolve, milliseconds, null); })]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

function timeMs(value) {
  return Number.isFinite(value) && value >= 0 && value < 3_600_000 ? Math.floor(value * 1000 + 1e-6) : null;
}

function visibleRegion(region, bounds, scale) {
  if (!region || ![region.x, region.y, region.width, region.height].every(value => Number.isFinite(value) && value >= 0)) return;
  const x = Math.max(0, Math.floor(region.x * scale));
  const y = Math.max(0, Math.floor(region.y * scale));
  const width = Math.min(bounds.width - x, Math.ceil(region.width * scale));
  const height = Math.min(bounds.height - y, Math.ceil(region.height * scale));
  if (width >= 8 && height >= 8) return { x, y, width, height };
}

export async function controlCinemaPlayer(contents, action) {
  const top = contents.mainFrame;
  const frames = [top, ...top.framesInSubtree.filter(frame => frame !== top)].slice(0, 24);
  const candidates = (await Promise.all(frames.map(async frame => {
    const info = await deadline(() => frame.executeJavaScript(sample), 750);
    return info?.hasPlayer === true ? { frame, info } : null;
  }))).filter(Boolean);
  candidates.sort((a, b) => Number(b.info.playing === true) - Number(a.info.playing === true) ||
    (Number(b.info.area) || 0) - (Number(a.info.area) || 0));
  const selected = candidates[0];
  if (!selected || contents.isDestroyed() || top !== contents.mainFrame) return false;
  return await deadline(() => selected.frame.executeJavaScript('(' + inspectPlayer.toString() + ')(false, ' + JSON.stringify(action) + ')', true), 1600) === true;
}

export async function probeCinemaPlayer(contents, bounds, mode) {
  const top = contents.mainFrame;
  const frames = top.framesInSubtree.slice(0, 24);
  const samples = (await Promise.all(frames.map(async frame => {
    if (!/^(?:https:|about:(?:blank|srcdoc))/.test(frame.url)) return;
    const info = await deadline(() => frame.executeJavaScript(sample), 900);
    if (info && typeof info === 'object') return { frame, info };
  }))).filter(Boolean);
  const hasClock = sample => clocks.some(clock => timeMs(sample.info.clocks?.[clock]) !== null);
  samples.sort((a, b) => Number(b.info.playing === true) - Number(a.info.playing === true) ||
    Number(b.info.ready === true) - Number(a.info.ready === true) || Number(hasClock(b)) - Number(hasClock(a)) ||
    (Number(b.info.area) || 0) - (Number(a.info.area) || 0));
  const active = samples[0];
  const clock = clocks.find(method => timeMs(active?.info.clocks?.[method]) !== null) ?? null;
  const result = { clock, timeMs: clock ? timeMs(active.info.clocks[clock]) : null, capture: null, png: null,
    protected: active?.info.protected === true };
  if (mode === 'clock' || result.protected || top !== contents.mainFrame || contents.isDestroyed()) return result;

  async function native(region) {
    // A capture rectangle can become Chromium's preferred viewport size on the next fullscreen request.
    const image = await deadline(() => contents.capturePage(undefined, { stayHidden: true, stayAwake: true }), 1600);
    if (!image || image.isEmpty()) return null;
    if (mode === 'test') return true;
    let cropped = image;
    if (region) {
      const { width, height } = image.getSize();
      const scaleX = width / bounds.width;
      const scaleY = height / bounds.height;
      const x = Math.floor(region.x * scaleX);
      const y = Math.floor(region.y * scaleY);
      const right = Math.min(width, Math.ceil((region.x + region.width) * scaleX));
      const bottom = Math.min(height, Math.ceil((region.y + region.height) * scaleY));
      cropped = image.crop({ x, y, width: right - x, height: bottom - y });
    }
    if (cropped.isEmpty()) return null;
    const png = cropped.toPNG();
    return png.length <= maxPngBytes ? png : null;
  }
  const region = visibleRegion(active?.info.region, bounds, contents.getZoomFactor());
  const video = region && await native(region);
  if (video) return { ...result, capture: 'videoRegion', png: mode === 'test' ? null : video };

  if (active?.info.ready === true) {
    const frame = await deadline(() => active.frame.executeJavaScript(encode), 1600);
    if (typeof frame?.png === 'string' && frame.png.length <= maxPngBytes * 4 / 3 + 28 &&
        frame.png.startsWith('data:image/png;base64,')) {
      const png = Buffer.from(frame.png.slice(22), 'base64');
      if (png.length > 8 && png.length <= maxPngBytes && png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
        return { ...result, capture: 'videoFrame', timeMs: timeMs(frame.time) ?? result.timeMs, png: mode === 'test' ? null : png };
      }
    }
  }
  const page = await native();
  return page ? { ...result, capture: 'pageRegion', png: mode === 'test' ? null : page } : result;
}
