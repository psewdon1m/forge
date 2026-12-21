import { wavelengthDistribution, type WavelengthOptions } from './wavelength-analysis';
import type { ScopePixels } from './scope-analysis';

self.onmessage = ({ data }: MessageEvent<{ pixels: ScopePixels; options: WavelengthOptions }>) => {
  const result = wavelengthDistribution(data.pixels, data.options);
  self.postMessage(result, { transfer: result.weights ? [result.counts.buffer, result.weights.buffer] : [result.counts.buffer] });
};
