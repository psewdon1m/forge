import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import executablePath from 'electron';
import { _electron } from '@playwright/test';
import { createServer } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const parent = path.join(root, '.local', 'qualification');
await mkdir(parent, { recursive: true });
const run = await mkdtemp(path.join(parent, 'exposure-webgpu-'));
const server = await createServer({ root, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'qualification-page', configureServer(server) {
    server.middlewares.use('/exposure-qualification', (_request, response) => {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><meta charset="utf-8"><title>Exposure WebGPU qualification</title>');
    });
  } }],
});
try {
  await server.listen();
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/exposure-qualification';
  const app = await _electron.launch({ executablePath, args: [root], env: {
    ...process.env, FORGE_QUALIFICATION: '1', FORGE_QUALIFICATION_DATA: path.join(run, 'Profile'),
  } });
  try {
    const first = await app.firstWindow();
    const opened = app.waitForEvent('window', { predicate: candidate => candidate !== first });
    await app.evaluate(({ BrowserWindow }, url) => {
      const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
      void window.loadURL(url);
    }, url);
    const page = await opened;
    await page.waitForURL(url);
    page.on('console', message => console.log(message.text()));
    const report = await page.evaluate(async () => {
      const { requestExposureGpu } = await import('/ui/src/exposure-gpu.ts');
      const { exposureDefaults, exposureSettings, measureExposure } = await import('/ui/src/exposure-analysis.ts');
      const { renderExposure } = await import('/ui/src/exposure-render.ts');
      const { requestScopeDevice, setScopeAcceleration } = await import('/ui/src/scope-device.ts');
      const { prepareWavelengthGpu, requestWavelengthAnalysis } = await import('/ui/src/wavelength-gpu.ts');
      const { wavelengthDistribution } = await import('/ui/src/wavelength-analysis.ts');
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter || adapter.info.isFallbackAdapter) throw new Error('A hardware WebGPU adapter is required.');
      const { vendor, architecture } = adapter.info;
      const gpu = await requestExposureGpu();
      if (!gpu) throw new Error('WebGPU exposure initialization failed.');
      const device = await requestScopeDevice();

      function testImage(width, height, alternate = 0) {
        const image = new ImageData(width, height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const index = y * width + x;
          const gray = (x + alternate) & 255;
          image.data[index * 4] = y < 16 ? gray : (x * 3 + y + alternate) & 255;
          image.data[index * 4 + 1] = y < 16 ? gray : (x + y * 7 + alternate) & 255;
          image.data[index * 4 + 2] = y < 16 ? gray : (x * 11 + y * 13 + alternate) & 255;
          image.data[index * 4 + 3] = index % 57 ? 255 : index % 114 ? 127 : 0;
        }
        return image;
      }

      const modes = [
        ['falseColor', exposureSettings({ ...exposureDefaults, showLimits: true })],
        ['falseColor', exposureSettings({ ...exposureDefaults, falseProfile: 'spectrum', spectrumLow: 12.5, spectrumHigh: 83.3 })],
        ['falseColor', exposureSettings({ falseProfile: 'redVideo' })],
        ['falseColor', exposureSettings({ ...exposureDefaults, falseProfile: 'custom', opacity: 1,
          zones: [{ label: 'Custom', low: 50.19607925415039, high: 90, color: '#ff0055' }] })],
        ['stopZone', exposureSettings({ ...exposureDefaults, lowLimit: 10, highLimit: 92.5 })],
        ['stopZone', exposureSettings({ ...exposureDefaults, grey: .0361124612390995, opaqueOnly: true,
          region: { x: 0, y: 0, width: .93, height: .85 } })],
        ['stopZone', exposureSettings({ opacity: 1, stopPalette: [{ value: -1, color: '#123456' }, { value: 1, color: '#fedcba' }],
          stopSpecial: { black: '#771100', below: '#07ff88', above: '#aaeebb' } })],
        ['zebra', exposureSettings({ ...exposureDefaults, showLimits: true, zebras: [
          { enabled: true, mode: 'range', low: 50.19607925415039, high: 80, color: '#ff0066' },
          { enabled: true, mode: 'outside', low: 65, high: 77, color: '#0055ff' },
        ] })],
        ['zebra', exposureSettings({ ...exposureDefaults, zebras: [
          { enabled: true, mode: 'below', low: 0, high: 60, color: '#ff0066', channel: 'any', orientation: 'horizontal' },
          { enabled: true, mode: 'above', low: 60, high: 100, color: '#0055ff', channel: 'all', orientation: 'vertical' },
        ] }), 256],
        ['zebra', exposureSettings({ zebras: [
          { enabled: true, mode: 'above', low: 90, high: 100, color: '#ff0066', channel: 'red' },
          { enabled: true, mode: 'outside', low: 12, high: 88, color: '#0055ff', channel: 'green' },
        ] })],
      ];
      const image = testImage(512, 256);
      const cpuCanvas = document.createElement('canvas');
      const gpuCanvas = document.createElement('canvas');
      document.body.append(cpuCanvas, gpuCanvas);
      const format = navigator.gpu.getPreferredCanvasFormat();
      const target = device.createTexture({ size: [image.width, image.height], format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const readback = device.createBuffer({ size: image.width * image.height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const offscreen = document.createElement('canvas');
      let activeTarget = target;
      offscreen.getContext = () => ({ configure() {}, getCurrentTexture: () => activeTarget });
      const pixels = image => ({ width: image.width, height: image.height, data: image.data, input: 'display' });
      const checks = [];
      for (const [kind, settings, maxEdge = 512] of modes) {
        const phase = kind === 'zebra' ? 2.25 : 0;
        const result = measureExposure(kind, pixels(image), settings);
        renderExposure(cpuCanvas, image, result, kind, settings, true, phase, maxEdge);
        const width = cpuCanvas.width, height = cpuCanvas.height;
        activeTarget = width === image.width && height === image.height ? target :
          device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        await gpu.draw(offscreen, image, kind, settings, true, phase, maxEdge);
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: activeTarget }, { buffer: readback, bytesPerRow: width * 4 }, [width, height]);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const actual = new Uint8Array(readback.getMappedRange(), 0, width * height * 4);
        const expected = cpuCanvas.getContext('2d').getImageData(0, 0, width, height).data;
        let max = 0, beyond = 0, first = null;
        for (let offset = 0; offset < actual.length; offset += 4) {
          const actualColor = format === 'bgra8unorm'
            ? [actual[offset + 2], actual[offset + 1], actual[offset], actual[offset + 3]] : [...actual.subarray(offset, offset + 4)];
          const expectedColor = [0, 1, 2].map(channel => Math.round(expected[offset + channel] * expected[offset + 3] / 255));
          expectedColor.push(expected[offset + 3]);
          const diff = Math.max(...actualColor.map((value, channel) => Math.abs(value - expectedColor[channel])));
          max = Math.max(max, diff);
          if (diff > (expected[offset + 3] === 255 ? 1 : 3)) {
            beyond++;
            first ??= { x: offset / 4 % width, y: Math.floor(offset / 4 / width),
              input: [...image.data.slice(offset, offset + 4)], actual: actualColor, expected: expectedColor };
          }
        }
        readback.unmap();
        if (activeTarget !== target) activeTarget.destroy();
        const stats = await gpu.statistics(image, kind, settings);
        const counters = ['valid', 'omitted', 'black', 'zones', 'zebras', 'high', 'low', 'anyHigh', 'allHigh', 'underPalette', 'overPalette',
          'outsideRegion', 'excludedInRegion', 'unmapped', 'signalBelow', 'signalAbove', 'boundaryLow', 'boundaryHigh'];
        const mismatches = counters.filter(key => JSON.stringify(stats[key]) !== JSON.stringify(result.summary[key]))
          .map(key => ({ key, cpu: result.summary[key], gpu: stats[key] }));
        const numericMax = Math.max(...['min', 'mean', 'max', 'p1', 'p50', 'p99'].map(key => Math.abs(stats[key] - result.summary[key])));
        checks.push({ kind, max, beyond, first, mismatches, numericMax });
      }
      const blackFrame = new ImageData(256, 256);
      for (let index = 0; index < blackFrame.data.length; index += 8) blackFrame.data[index + 3] = 255;
      const black = await gpu.statistics(blackFrame, 'stopZone', exposureDefaults);
      const blackReference = measureExposure('stopZone', pixels(blackFrame), exposureDefaults).summary;
      const blackMatches = Object.entries(blackReference).every(([key, value]) =>
        JSON.stringify(value) === JSON.stringify(black[key]));
      target.destroy();
      readback.destroy();
      const median = timings => timings.sort((a, b) => a - b)[Math.floor(timings.length / 2)];
      const settings = exposureDefaults;
      const reports = [];
      for (const [width, height] of [[1920, 1080], [3840, 2160]]) {
        const images = [testImage(width, height), testImage(width, height, 5)];
        for (const kind of ['falseColor', 'stopZone', 'zebra', 'all']) {
          const monitors = kind === 'all' ? ['falseColor', 'stopZone', 'zebra'] : [kind];
          const cpu = [], webgpu = [], statistics = [];
          const canvases = monitors.map(() => document.createElement('canvas'));
          canvases.forEach(canvas => document.body.append(canvas));
          for (let index = 0; index < 8; index++) {
            const source = images[index % images.length];
            const image = new ImageData(source.data, source.width, source.height);
            let start = performance.now();
            for (const kind of monitors) {
              renderExposure(cpuCanvas, image, measureExposure(kind, pixels(image), settings), kind, settings, true);
            }
            if (index) cpu.push(performance.now() - start);
            start = performance.now();
            await Promise.all(monitors.map((kind, index) => gpu.draw(canvases[index], image, kind, settings, true, 0, 960)));
            if (index) webgpu.push(performance.now() - start);
            start = performance.now();
            await Promise.all(monitors.map(kind => gpu.statistics(image, kind, settings)));
            if (index) statistics.push(performance.now() - start);
          }
          reports.push({ width, height, kind, cpu: median(cpu), webgpu: median(webgpu), statistics: median(statistics) });
          canvases.forEach(canvas => canvas.remove());
        }
      }
      const waveGpu = await prepareWavelengthGpu();
      if (!waveGpu) throw new Error('WebGPU wavelength initialization failed.');
      const waveBase = testImage(3840, 2160);
      const wavelength = { cpu: [], gpu: [], matching: true, backends: [] };
      const binsEqual = (cpu, gpu) => gpu && ['total', 'spectral', 'neutral', 'purple', 'undefinedCount', 'excluded'].every(key => cpu[key] === gpu[key]) &&
        cpu.counts.every((value, index) => value === gpu.counts[index]);
      for (let index = 0; index < 17; index++) {
        const width = waveBase.width;
        const height = waveBase.height - index;
        const input = new ImageData(waveBase.data.subarray(0, width * height * 4), width, height);
        // Keep the gate at 4K; direct parity also covers differently sized samples.
        const start = performance.now();
        const reference = wavelengthDistribution(input);
        if (index) wavelength.cpu.push(performance.now() - start);
        const begun = performance.now();
        const measured = await waveGpu.measure(input);
        if (index) wavelength.gpu.push(performance.now() - begun);
        wavelength.matching &&= binsEqual(reference, measured);
      }
      for (let index = 0; index < 9; index++) {
        const input = new ImageData(waveBase.data, waveBase.width, waveBase.height);
        const measured = await requestWavelengthAnalysis(input);
        wavelength.backends.push(measured.backend);
        wavelength.matching &&= binsEqual(wavelengthDistribution(input), measured.distribution);
        await new Promise(resolve => setTimeout(resolve, 18));
      }
      wavelength.cpu = median(wavelength.cpu);
      wavelength.gpu = median(wavelength.gpu);
      device.destroy();
      await device.lost;
      const lost = !await requestExposureGpu();
      setScopeAcceleration(false);
      const disabled = !await requestExposureGpu();
      setScopeAcceleration(true);
      const recovered = Boolean(await requestExposureGpu());
      return { adapter: { vendor, architecture }, checks, reports, blackMatches, wavelength, lost, disabled, recovered };
    });
    await writeFile(path.join(run, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ ...report, run }, null, 2));
    assert(report.lost && report.disabled && report.recovered);
    assert(report.checks.every(check => check.beyond === 0), 'Overlay must match the CPU reference within one code value on opaque pixels');
    assert(report.checks.every(check => check.mismatches.length === 0 && check.numericMax <= .002),
      'GPU coverage counts must match exactly and statistics must match within tolerance');
    assert(report.blackMatches, 'A frame with black and fully transparent pixels must preserve exact counts');
    assert(report.wavelength.matching, 'Wavelength bins and counters must match the CPU calculation');
    if (report.wavelength.backends.includes('gpu')) assert(report.wavelength.backends.slice(0, 3).every(backend => backend === 'cpu'));
  } finally { await app.close(); }
} finally { await server.close(); }
