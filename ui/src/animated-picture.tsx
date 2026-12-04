import { useEffect, useRef, useState } from 'react';
import { MediaControls } from './media-controls';
import { PhotoViewer } from './photo-viewer';
import { MediaGuides, MediaViewControls, mediaFlip, type MediaView } from './media-view-tools';

type Frame = { displayWidth: number; displayHeight: number; close(): void };
type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(options: { frameIndex: number }): Promise<{ image: Frame & CanvasImageSource }>;
  close(): void;
};
type DecoderConstructor = new(options: { data: ArrayBuffer; type: string }) => Decoder;

function intervals(bytes: Uint8Array, format: 'gif' | 'webp') {
  const delays: number[] = [];
  if (format === 'webp') {
    const view = new DataView(bytes.buffer);
    for (let at = 12; at + 8 <= bytes.length;) {
      const length = view.getUint32(at + 4, true);
      if (at + 8 + length > bytes.length) break;
      if (length >= 16 && view.getUint32(at) === 0x414e4d46) {
        const duration = view.getUint16(at + 20, true) + 65_536 * bytes[at + 22];
        delays.push(Math.max(20, duration) / 1000);
      }
      at += 8 + length + length % 2;
    }
    return delays;
  }
  const table = (flags: number) => flags & 128 ? 3 * (2 << (flags & 7)) : 0;
  const blocks = (at: number) => {
    for (let size = bytes[at++]; size && at < bytes.length; size = bytes[at++]) at += size;
    return at;
  };
  let delay = .1;
  for (let at = 13 + table(bytes[10]); at < bytes.length;) {
    const kind = bytes[at++];
    if (kind === 0x21) {
      const label = bytes[at++];
      if (label === 0xf9 && bytes[at] === 4 && at + 4 < bytes.length) {
        delay = Math.max(2, bytes[at + 2] + 256 * bytes[at + 3]) / 100;
      }
      at = blocks(at);
    } else if (kind === 0x2c && at + 9 < bytes.length) {
      at = blocks(at + 10 + table(bytes[at + 8]));
      delays.push(delay);
      delay = .1;
    } else break;
  }
  return delays;
}

export function AnimatedPicture({ src, name, format }: { src: string; name: string; format: 'gif' | 'webp' }) {
  const [animation, setAnimation] = useState<{ ends: number[]; decoder: Decoder }>();
  const [staticPicture, setStaticPicture] = useState(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [tools, setTools] = useState<MediaView>({});
  const [aspect, setAspect] = useState<number>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const duration = animation?.ends.at(-1) ?? 0;
  const index = animation ? Math.max(0, animation.ends.findIndex(end => time < end)) : 0;

  useEffect(() => {
    const ImageDecoder = (globalThis as { ImageDecoder?: DecoderConstructor }).ImageDecoder;
    if (!ImageDecoder) { setStaticPicture(true); return; }
    const controller = new AbortController();
    let decoder: Decoder | undefined;
    void (async () => {
      const response = await fetch(src, { signal: controller.signal });
      if (!response.ok) throw new Error('Could not read the image.');
      const data = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      const delays = intervals(new Uint8Array(data), format);
      if (delays.length < 2) { setStaticPicture(true); return; }
      decoder = new ImageDecoder({ data, type: 'image/' + format });
      await decoder.tracks.ready;
      if (controller.signal.aborted) return;
      const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
      if (count < 2) { setStaticPicture(true); return; }
      let elapsed = 0;
      const ends = Array.from({ length: count }, (_, frame) => elapsed += delays[frame] ?? .1);
      setAnimation({ ends, decoder });
    })().catch(() => { if (!controller.signal.aborted) setStaticPicture(true); });
    return () => { controller.abort(); decoder?.close(); };
  }, [format, src]);

  useEffect(() => {
    const target = canvas.current;
    if (!animation || !target) return;
    let active = true;
    void animation.decoder.decode({ frameIndex: index }).then(({ image }) => {
      try {
        if (!active) return;
        target.width = image.displayWidth;
        target.height = image.displayHeight;
        target.getContext('2d')?.drawImage(image, 0, 0);
        setAspect(image.displayWidth / image.displayHeight);
      } finally { image.close(); }
    }).catch(() => {});
    return () => { active = false; };
  }, [animation, index]);

  useEffect(() => {
    if (!playing || !duration) return;
    let previous = performance.now();
    const update = (now: number) => {
      const step = (now - previous) / 1000;
      previous = now;
      setTime(current => (current + step) % duration);
      frame = requestAnimationFrame(update);
    };
    let frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [duration, playing]);

  if (staticPicture) return <PhotoViewer src={src} name={name} />;
  if (!animation) return <p role="status">Opening image…</p>;
  return <section className="file-viewer-video">
    <MediaViewControls value={tools} onChange={key => setTools(current => ({ ...current, [key]: !current[key] }))} />
    <div className="file-viewer-picture">
      <canvas ref={canvas} aria-label={name} style={{ transform: mediaFlip(tools) }} />
      {aspect && <MediaGuides value={tools} aspect={aspect} />}
    </div>
    <MediaControls media="animation" time={time} duration={duration} playing={playing}
      frame={'Frame ' + (index + 1) + '/' + animation.ends.length} onPlayPause={() => setPlaying(!playing)}
      onSeek={value => setTime(Math.min(value, Math.max(0, duration - .00001)))} />
  </section>;
}
