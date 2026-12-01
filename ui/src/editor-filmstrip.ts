import { useEffect, useState } from 'react';

type Filmstrip = { src: string; images: { time: number; url: string }[] };

function mediaEvent(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    if (signal.aborted) { resolve(false); return; }
    function finish(ok: boolean) {
      signal.removeEventListener('abort', stop);
      video.removeEventListener('error', stop);
      video.removeEventListener(event, ready);
      resolve(ok);
    }
    const stop = () => finish(false);
    const ready = () => finish(true);
    signal.addEventListener('abort', stop, { once: true });
    video.addEventListener('error', stop, { once: true });
    video.addEventListener(event, ready, { once: true });
  });
}

export function useEditorFilmstrip(src: string | undefined, duration: number) {
  const [strip, setStrip] = useState<Filmstrip>();
  useEffect(() => {
    if (!src || !(duration > 0)) return;
    const movie = document.createElement('video');
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(12_000)]);
    movie.preload = 'auto';
    movie.muted = true;
    movie.crossOrigin = 'anonymous';
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 68;
    const context = canvas.getContext('2d');
    const clear = () => { movie.removeAttribute('src'); movie.load(); };
    void (async () => {
      if (!context) return;
      const loading = mediaEvent(movie, 'loadeddata', signal);
      movie.src = src;
      if (!await loading || !movie.videoWidth || !movie.videoHeight) return;
      const images: Filmstrip['images'] = [];
      const count = Math.min(12, Math.max(1, Math.ceil(duration * 4)));
      for (let index = 0; index < count && !signal.aborted; index++) {
        const time = duration * index / count;
        if (index) {
          const seeking = mediaEvent(movie, 'seeked', signal);
          movie.currentTime = time;
          if (!await seeking) break;
        }
        const scale = Math.max(canvas.width / movie.videoWidth, canvas.height / movie.videoHeight);
        const width = movie.videoWidth * scale;
        const height = movie.videoHeight * scale;
        context.drawImage(movie, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        images.push({ time, url: canvas.toDataURL('image/jpeg', .68) });
        if (index === 0) setStrip({ src, images: [...images] });
      }
      if (!stop.signal.aborted && images.length) setStrip({ src, images });
    })().catch(() => {}).finally(clear);
    return () => { stop.abort(); clear(); };
  }, [src, duration]);
  return strip?.src === src ? strip?.images : undefined;
}
