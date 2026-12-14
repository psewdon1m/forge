import { measureExposure, type ExposureKind, type ExposurePixels, type ExposureSettings } from './exposure-analysis';

self.addEventListener('message', (event: MessageEvent<{ kind: ExposureKind; pixels: ExposurePixels; settings: ExposureSettings }>) => {
  try {
    const result = measureExposure(event.data.kind, event.data.pixels, event.data.settings);
    const transfer = [result.signal, result.linearY, result.stopsFromGrey, result.ids, result.flags, result.headroom]
      .flatMap(array => array ? [array.buffer] : []);
    self.postMessage({ result }, { transfer });
  } catch {
    self.postMessage({ error: true });
  }
});
