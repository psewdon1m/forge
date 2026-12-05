import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { gpuEffects, type EffectFrame, type VisualEffects } from './live-editor-gpu';
import { cpuEffects } from './live-editor-cpu';

export function LiveEffectsFrame({ source, frame, effects, opaque }: {
  source: RefObject<HTMLImageElement | HTMLVideoElement | null>; frame: EffectFrame; effects: VisualEffects; opaque: boolean;
}) {
  const gpuCanvas = useRef<HTMLCanvasElement>(null);
  const cpuCanvas = useRef<HTMLCanvasElement>(null);
  const gpu = useRef<ReturnType<typeof gpuEffects>>(undefined);
  const [acceleration, setAcceleration] = useState<boolean>();
  const cpu = useRef<ReturnType<typeof cpuEffects>>(undefined);

  useEffect(() => {
    let active = true;
    const request = window.forge?.project.readHardwareAcceleration();
    if (request) void request.then(reply => {
      if (active) setAcceleration(!reply.ok || reply.value.enabled);
    }).catch(() => { if (active) setAcceleration(true); });
    else setAcceleration(true);
    return () => { active = false; };
  }, []);

  useLayoutEffect(() => {
    if (!acceleration) return;
    const canvas = gpuCanvas.current!;
    function open() {
      try { gpu.current = gpuEffects(canvas); }
      catch (error) { console.warn('Editor GPU preview is unavailable', error); }
    }
    const lost = (event: Event) => event.preventDefault();
    open();
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', open);
    return () => {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', open);
      gpu.current?.dispose();
      gpu.current = undefined;
    };
  }, [acceleration]);

  useLayoutEffect(() => {
    const media = source.current;
    if (!media) return;
    const video = media instanceof HTMLVideoElement ? media : undefined;
    const gpuSurface = gpuCanvas.current!, cpuSurface = cpuCanvas.current!;
    let callback: number | undefined;
    function draw() {
      if (video ? video.readyState < 2 : !(media as HTMLImageElement).naturalWidth) return;
      let painted = false;
      try { painted = gpu.current?.paint(media!, frame, effects, opaque) ?? false; }
      catch (error) {
        gpu.current?.dispose();
        gpu.current = undefined;
        console.warn('Editor GPU preview switched to CPU', error);
      }
      if (!painted) {
        cpu.current ??= cpuEffects(cpuSurface);
        if (cpu.current?.paint(media!, frame, effects, opaque)) {
          gpuSurface.hidden = true;
          cpuSurface.hidden = false;
          cpuSurface.dataset.preview = 'cpu';
        }
      } else {
        gpuSurface.hidden = false;
        cpuSurface.hidden = true;
        gpuSurface.dataset.preview = 'gpu';
      }
    }
    function nextFrame() {
      draw();
      callback = video?.requestVideoFrameCallback(nextFrame);
    }
    const events = ['load', 'loadeddata', 'seeked'];
    for (const event of events) media.addEventListener(event, draw);
    gpuSurface.addEventListener('webglcontextlost', draw);
    gpuSurface.addEventListener('webglcontextrestored', draw);
    nextFrame();
    return () => {
      if (callback !== undefined) video?.cancelVideoFrameCallback(callback);
      for (const event of events) media.removeEventListener(event, draw);
      gpuSurface.removeEventListener('webglcontextlost', draw);
      gpuSurface.removeEventListener('webglcontextrestored', draw);
    };
  }, [acceleration, source, frame.x, frame.y, frame.width, frame.height, frame.rotatedWidth, frame.rotatedHeight,
    frame.sourceWidth, frame.sourceHeight, frame.rotation, frame.flipX, frame.flipY, effects, opaque]);

  return <><canvas ref={gpuCanvas} className="live-media-processed" aria-hidden="true" hidden />
    <canvas ref={cpuCanvas} className="live-media-processed" aria-hidden="true" hidden /></>;
}
