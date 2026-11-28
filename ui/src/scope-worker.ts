import { accumulateScopes, type MeasureKind, type PixelRegion, type ScopePixels } from './scope-analysis';

type Work = { id: number; pixels: ScopePixels; kinds: MeasureKind[]; region: PixelRegion };

self.addEventListener('message', (event: MessageEvent<Work>) => {
  const { id, pixels, kinds, region } = event.data;
  try {
    const counts = accumulateScopes(pixels, new Set(kinds), region);
    self.postMessage({ id, counts }, { transfer: [counts.buffer] });
  } catch {
    self.postMessage({ id, error: true });
  }
});
