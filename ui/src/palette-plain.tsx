import { useEffect, useId, useMemo, useState, type RefObject } from 'react';
import type { PaletteColors, PaletteFrame, PaletteSummary, Swatch } from './project-api';
import { getScopeMedia, readScopeMedia, scopeMediaKey, subscribeScopeMedia, videoFrameTime, type ScopeSource } from './scope-media';
import { loadVideoScopeFrame } from './video-player';

export const defaultPaletteColors = 4;
const paletteChoices: PaletteColors[] = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
const visibleColors = 8;

export function readPaletteColors(payload: string): PaletteColors | undefined {
  try {
    const colors = JSON.parse(payload)?.colors;
    return paletteChoices.includes(colors) ? colors : undefined;
  } catch {
    return undefined;
  }
}

export type PaletteInput = { id: string; source: string; colors?: PaletteColors; video?: ScopeSource };

function videoPaletteFrame(versionId: string, time: number, pixels: ImageData): PaletteFrame {
  const scale = Math.min(1, 256 / Math.max(pixels.width, pixels.height));
  const width = Math.max(1, Math.round(pixels.width * scale));
  const height = Math.max(1, Math.round(pixels.height * scale));
  let rgba = pixels.data;
  if (scale < 1) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = Math.floor((y + .5) * pixels.height / height) * pixels.width * 4;
      for (let x = 0; x < width; x++) {
        const source = row + Math.floor((x + .5) * pixels.width / width) * 4;
        const target = (y * width + x) * 4;
        rgba[target] = pixels.data[source];
        rgba[target + 1] = pixels.data[source + 1];
        rgba[target + 2] = pixels.data[source + 2];
        rgba[target + 3] = pixels.data[source + 3];
      }
    }
  }
  return { versionId, timeUs: Math.round(time * 1_000_000), width, height, rgba };
}

function retryable(code: string) {
  return code === 'PROJECT_BUSY' || code === 'CORE_BUSY' || code === 'REVISION_CONFLICT';
}

type Result = { colors: PaletteColors; summary?: PaletteSummary; pending?: boolean; error?: string };
type CachedResult = { source: string; preference?: PaletteColors; result: Result };

export function useLivePalettes(projectId: string, inputs: PaletteInput[], revision: RefObject<number>, paused: boolean) {
  const [cache, setCache] = useState<{ projectId: string; values: ReadonlyMap<string, CachedResult> }>();
  const inputKey = JSON.stringify(inputs);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !projectId || paused) return;
    const queue: PaletteInput[] = JSON.parse(inputKey);
    if (!queue.length) return;
    let active = true;
    let operationId: string | undefined;
    let timer: number | undefined;
    let running = false;
    const pending = new Map<string, PaletteInput>();
    function publish(input: PaletteInput, result: Result) {
      if (!active) return;
      setCache(previous => {
        const values = new Map(previous?.projectId === projectId ? previous.values : undefined);
        values.set(input.id, { source: input.source, preference: input.colors, result });
        return { projectId, values };
      });
    }

    async function update(input: PaletteInput) {
      let colors = input.colors ?? defaultPaletteColors;
      while (active) {
        try {
          const status = await api!.paletteStatus({ projectId, targetId: input.id });
          if (!active) return;
          if (!status.ok) {
            if (retryable(status.error.code)) {
              await new Promise(resolve => window.setTimeout(resolve, 200));
              continue;
            }
            publish(input, { colors, error: status.error.message });
            return;
          }
          colors = input.colors ?? status.value.latest?.colors ?? defaultPaletteColors;
          const video = input.video;
          const frame = video && getScopeMedia(scopeMediaKey(video))?.frame;
          if (video && frame?.time === undefined) return;
          const timeUs = frame?.time === undefined ? undefined : Math.round(frame.time * 1_000_000);
          if (status.value.state === 'current' && status.value.latest?.colors === colors &&
              status.value.latest.frameTimeUs === timeUs) {
            publish(input, { colors, summary: status.value.latest });
            return;
          }
          if (status.value.message) {
            publish(input, { colors, error: status.value.message });
            return;
          }
          if (!video) publish(input, { colors, pending: true });
          operationId = crypto.randomUUID();
          const reply = await api!.runPalette({
            projectId, targetId: input.id, operationId, baseRevision: revision.current, colors,
            frame: video && frame?.time !== undefined ? videoPaletteFrame(video.versionId, frame.time, frame.pixels) : undefined,
          });
          operationId = undefined;
          if (!active) return;
          if (reply.ok) {
            publish(input, { colors, summary: reply.value });
            return;
          }
          if (!retryable(reply.error.code)) {
            publish(input, { colors, error: reply.error.message });
            return;
          }
          await new Promise(resolve => window.setTimeout(resolve, 200));
        } catch {
          operationId = undefined;
          publish(input, { colors, error: 'Forge Core could not update the palette.' });
          return;
        }
      }
    }

    function schedule() {
      if (!active || timer !== undefined || running || !pending.size) return;
      timer = window.setTimeout(async () => {
        timer = undefined;
        running = true;
        for (const id of [...pending.keys()]) {
          if (!active) break;
          const input = pending.get(id)!;
          pending.delete(id);
          await update(input);
        }
        running = false;
        schedule();
      }, 200);
    }

    const subscriptions = queue.flatMap(input => {
      const video = input.video;
      if (!video) {
        pending.set(input.id, input);
        return [];
      }
      const key = scopeMediaKey(video);
      function frameChanged() {
        const media = getScopeMedia(key);
        if (media?.frame) {
          pending.set(input.id, input);
          schedule();
        } else if (media?.error) {
          publish(input, { colors: input.colors ?? defaultPaletteColors, error: media.error });
        }
      }
      const unsubscribe = subscribeScopeMedia(key, frameChanged);
      readScopeMedia(key, () => loadVideoScopeFrame(video));
      frameChanged();
      return [unsubscribe];
    });
    schedule();
    return () => {
      active = false;
      window.clearTimeout(timer);
      subscriptions.forEach(unsubscribe => unsubscribe());
      if (operationId) void api.cancelAnalysis({ projectId, operationId }).catch(() => {});
    };
  }, [projectId, inputKey, paused, revision]);

  return useMemo(() => {
    const queue: PaletteInput[] = JSON.parse(inputKey);
    return new Map(queue.map(input => {
      const saved = cache?.projectId === projectId ? cache.values.get(input.id) : undefined;
      const result: Result = saved?.source === input.source && saved.preference === input.colors
        ? saved.result : { colors: input.colors ?? saved?.result.colors ?? defaultPaletteColors, pending: true };
      return [input.id, result];
    }));
  }, [cache, inputKey, projectId]);
}

function share(swatch: Swatch) {
  return (swatch.basisPoints / 100).toFixed(2) + '%';
}

function ordered(swatches: Swatch[]) {
  return [...swatches].sort((left, right) => right.basisPoints - left.basisPoints);
}

export function PaletteDistribution({ colors, tooltips = false }: { colors: Swatch[]; tooltips?: boolean }) {
  return <div className="palette-distribution" role="img" aria-label={colors.map(swatch => swatch.hex + ' ' + share(swatch)).join(', ')}>
    {colors.map(swatch => <span key={swatch.hex} title={tooltips ? swatch.hex + ' · ' + share(swatch) : undefined}
      style={{ backgroundColor: swatch.hex, flexBasis: share(swatch) }} />)}
  </div>;
}

export function PaletteCardPreview({ result }: { result?: Result }) {
  const swatches = result?.summary?.aggregate;
  if (!swatches?.length) return <span className="card-preview">
    {result?.pending ? 'Calculating…' : result?.error ? 'Palette unavailable' : result?.summary ? 'No visible colors' : 'Connect an image, video, or Gallery'}
  </span>;
  return <PaletteDistribution colors={ordered(swatches)} tooltips />;
}

export function ColorCard({ swatch }: { swatch: Swatch }) {
  const rgb = [1, 3, 5].map(offset => parseInt(swatch.hex.slice(offset, offset + 2), 16));
  const peak = Math.max(...rgb);
  const cmy = rgb.map(channel => peak ? Math.round((peak - channel) * 100 / peak) : 0);
  const cmyk = [...cmy, Math.round((255 - peak) * 100 / 255)];
  return <li>
    <span className="palette-color" aria-hidden="true" style={{ backgroundColor: swatch.hex }} />
    <div className="palette-color-summary"><code>{swatch.hex}</code><span>{share(swatch)}</span></div>
    <dl className="palette-color-values">
      <dt>RGB</dt><dd>{rgb.join(', ')}</dd>
      <dt>CMYK</dt><dd>{cmyk.map(value => value + '%').join(', ')}</dd>
    </dl>
  </li>;
}

export function PalettePlain({ preference, result, busy, onColors }: {
  preference?: PaletteColors;
  result?: Result;
  busy: boolean;
  onColors: (colors: PaletteColors) => void;
}) {
  const summary = result?.summary;
  const colorControl = useId();
  const swatches = summary ? ordered(summary.aggregate) : [];
  const scrollable = swatches.length > visibleColors;
  return <section className="palette-plain" aria-label="Palette analysis" aria-busy={result?.pending}>
    <div className="palette-control">
      <label htmlFor={colorControl}>Colors</label>
      <select id={colorControl} value={preference ?? result?.colors ?? defaultPaletteColors} disabled={busy}
        onChange={event => onColors(Number(event.currentTarget.value) as PaletteColors)}>
        {paletteChoices.map(colors => <option key={colors} value={colors}>{colors}</option>)}
      </select>
    </div>
    {result?.error && <p role="alert">{result.error}</p>}
    {result?.pending && <p role="status">Calculating palette…</p>}
    {!result && <p role="status">Connect an image, video, or Gallery in Space.</p>}
    {summary && <section className="palette-result" aria-label="Palette result">
      <div className="palette-grid-space">
        {swatches.length > 0
          ? <div className="palette-colors">
            <PaletteDistribution colors={swatches} />
            <div className="palette-scroll" role={scrollable ? 'region' : undefined}
              aria-label={scrollable ? 'Palette colors' : undefined} tabIndex={scrollable ? 0 : undefined}>
              <ul className="palette-swatches">{swatches.map(swatch => <ColorCard key={swatch.hex} swatch={swatch} />)}</ul>
            </div>
          </div>
          : <p role="status">No visible colors.</p>}
      </div>
      {summary.frameTimeUs !== undefined &&
        <p className="palette-caption">Frame time {videoFrameTime(summary.frameTimeUs / 1_000_000)}</p>}
      {(summary.transparentCount > 0 || !!summary.skippedVideos) && <p className="palette-caption">
        {[
          summary.transparentCount && summary.transparentCount + ' fully transparent',
          summary.skippedVideos && summary.skippedVideos + (summary.skippedVideos === 1 ? ' video skipped' : ' videos skipped'),
        ].filter(Boolean).join(' · ')}
      </p>}
    </section>}
  </section>;
}
