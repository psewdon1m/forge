import { wavelengthDistribution, wavelengthSampleLimit, type WavelengthDistribution, type WavelengthOptions } from './wavelength-analysis';

export async function measureExactWavelengths(pixels: ImageData, options: WavelengthOptions) {
  if (pixels.width * pixels.height <= wavelengthSampleLimit) return wavelengthDistribution(pixels, options);
  const { width, height, data } = pixels;
  const worker = new Worker(new URL('./wavelength-worker.ts', import.meta.url), { type: 'module' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<WavelengthDistribution>((resolve, reject) => {
      const fail = () => reject(new Error('The full frame could not be analyzed.'));
      worker.onmessage = event => resolve(event.data as WavelengthDistribution);
      worker.onerror = worker.onmessageerror = fail;
      timeout = setTimeout(fail, 45_000);
      worker.postMessage({ pixels: { width, height, data }, options });
    });
  } finally {
    clearTimeout(timeout);
    worker.terminate();
  }
}
